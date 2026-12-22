// Turns a trusted event (human-confirmed or human-reported) into a tracked case, and
// delivers its alerts. Two rules keep this dependable:
//  - The case id comes from the event id, so retries and double clicks can't make a second case.
//  - Every alert is saved as PENDING before it is sent, and only becomes SENT on real success.
import Dog from "../models/Dog.js";
import Shelter from "../models/Shelter.js";
import DogEvent from "../models/DogEvent.js";
import Case from "../models/Case.js";
import { gatherContext } from "./truthAgent.js";
import { triage } from "./triageAgent.js";
import * as arcade from "./arcadeService.js";

export const UNACKNOWLEDGED = ["TRIAGED", "ACTION_SENT"];
export const MAX_AUTO_ATTEMPTS = 5;
const STALE_SEND_MS = 2 * 60_000;

// Fixed table on purpose, so anyone can see why an alert went where it went.
const REMARK_RULES = {
  medical_urgent: { route: "SHELTER_MEDICINE", priority: "HIGH", teams: ["medical", "managers"] },
  medical_routine: { route: "SHELTER_MEDICINE", priority: "LOW", teams: ["medical"] },
  behavior: { route: "BEHAVIOR", priority: "MEDIUM", teams: ["behavior"] },
  facility: { route: "OPERATIONS", priority: "MEDIUM", teams: ["operations"] },
  enrichment: { route: "ROUTINE_ONLY", priority: "LOW", teams: ["enrichment"] },
  unclear: { route: "VOLUNTEER_REVIEW", priority: "MEDIUM", teams: ["managers"] }
};

const ROUTE_TEAMS = {
  SHELTER_MEDICINE: ["medical"],
  BEHAVIOR: ["behavior"],
  OPERATIONS: ["operations"],
  VOLUNTEER_REVIEW: ["operations"],
  ROUTINE_ONLY: []
};

// Minutes a team has to acknowledge before managers are alerted.
const ACK_DEFAULTS = { HIGH: 15, MEDIUM: 60, LOW: 240 };
export function ackWindowMs(priority) {
  return (Number(process.env[`ACK_MINUTES_${priority}`]) || ACK_DEFAULTS[priority] || 60) * 60_000;
}

export async function channelFor(dog, team) {
  const shelter = dog ? await Shelter.findById(dog.shelter.shelterId).lean() : null;
  return shelter?.routing?.[team] || null;
}

// Slack treats <...> as markup, so a typed "<!channel>" would ping everyone.
const slackEscape = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function alertText(caseDoc, dog, event, heading) {
  const where = dog?.shelter?.status === "IN_FOSTER" ? "in foster" : `kennel ${dog?.shelter?.kennel || "unknown"}`;
  const link = process.env.APP_URL ? `${process.env.APP_URL} → Active Cases` : "PetPilot → Active Cases";
  return [
    `${caseDoc.priority === "HIGH" ? ":rotating_light: " : ""}*${heading} — ${slackEscape(dog?.name || caseDoc.dogId)}* (${where})`,
    `> ${slackEscape(event?.description).replace(/\n/g, "\n> ")}`,
    slackEscape(caseDoc.context.summary),
    `Priority: ${caseDoc.priority} · Case ${caseDoc._id}`,
    `Acknowledge in ${link}`
  ].join("\n");
}

async function decide(event) {
  if (event.classification?.label) {
    const rule = REMARK_RULES[event.classification.label];
    return {
      ...rule,
      priority: event.classification.failed ? "HIGH" : rule.priority,
      summary: event.classification.reason
    };
  }
  const result = triage(event, await gatherContext(event.dogId, event));
  return { ...result, teams: ROUTE_TEAMS[result.route] };
}

/** Idempotent. Returns the event's case, creating and alerting on it if needed. */
export async function openCaseForEvent(event) {
  let caseDoc = await Case.findOne({ eventIds: event._id });
  if (!caseDoc) {
    const dog = await Dog.findById(event.dogId).lean();
    const { route, priority, summary, teams } = await decide(event);
    const needsAck = route !== "ROUTINE_ONLY";
    const now = new Date();

    const draft = {
      _id: `case_${event._id.replace(/^event_/, "")}`,
      dogId: event.dogId,
      eventIds: [event._id],
      status: needsAck ? "TRIAGED" : "RESOLVED",
      route,
      priority,
      context: { summary },
      ackDueAt: needsAck ? new Date(now.getTime() + ackWindowMs(priority)) : null,
      resolvedAt: needsAck ? null : now,
      resolutionNote: needsAck ? null : "Routine note, no follow-up needed."
    };

    // Teams can share a channel; post once per channel.
    const byChannel = new Map();
    for (const team of teams) {
      const channel = await channelFor(dog, team);
      const key = channel || `missing:${team}`;
      byChannel.set(key, { channel, teams: [...(byChannel.get(key)?.teams || []), team] });
    }
    draft.actions = [...byChannel.values()].map(({ channel, teams: t }) => ({
      type: "SLACK_MESSAGE",
      team: t.join(", "),
      channel,
      text: alertText(draft, dog, event, needsAck ? "Needs attention" : "Shelter note")
    }));
    // Camera findings get a next-day recheck; for typed remarks the vet team decides.
    if (route === "SHELTER_MEDICINE" && !event.classification?.label) {
      draft.actions.push({
        type: "CALENDAR_EVENT",
        text: `${dog?.name || event.dogId} — Medical Recheck`,
        scheduledFor: new Date(now.getTime() + 24 * 60 * 60_000)
      });
    }

    try {
      caseDoc = await Case.create(draft);
    } catch (err) {
      if (err.code !== 11000) throw err;
      caseDoc = await Case.findById(draft._id); // someone else opened it at the same moment
    }
  }

  await DogEvent.updateOne(
    { _id: event._id, routing: null },
    { routing: { route: caseDoc.route, priority: caseDoc.priority } }
  );
  await deliverActions(caseDoc._id);
  await refreshDogStatus(event.dogId);
  return Case.findById(caseDoc._id);
}

function isDue(action, now, force) {
  if (action.status === "PENDING") return action.attempts === 0 || now - action.lastAttemptAt > STALE_SEND_MS;
  if (action.status !== "FAILED") return false;
  if (force) return true;
  // Wait 1, 2, 4, 8 minutes between automatic tries.
  return action.attempts < MAX_AUTO_ATTEMPTS && now - action.lastAttemptAt >= 2 ** (action.attempts - 1) * 60_000;
}

/** Sends whatever is unsent and due. `force` retries failures immediately. */
export async function deliverActions(caseId, { force = false } = {}) {
  const caseDoc = await Case.findById(caseId).lean();
  if (!caseDoc) return;

  for (const action of caseDoc.actions) {
    if (!isDue(action, new Date(), force)) continue;
    // Once someone has the case, a late "please acknowledge" message would only mislead.
    if (action.type === "SLACK_MESSAGE" && (await Case.exists({ _id: caseId, acknowledgedBy: { $ne: null } }))) continue;

    // Claim this attempt so two senders can't both post it.
    const match = { _id: action._id, status: action.status, attempts: action.attempts };
    const claimed = await Case.updateOne(
      { _id: caseId, actions: { $elemMatch: match } },
      { $set: { "actions.$.status": "PENDING", "actions.$.lastAttemptAt": new Date() }, $inc: { "actions.$.attempts": 1 } }
    );
    if (!claimed.modifiedCount) continue;

    const result =
      action.type === "CALENDAR_EVENT"
        ? await arcade.createCareEvent(null, action.text, `DogOS case ${caseId}\n${caseDoc.context.summary}`, action.scheduledFor.toISOString())
        : await arcade.sendSlack(action.channel, action.text);

    await Case.updateOne(
      { _id: caseId, "actions._id": action._id },
      {
        $set: {
          "actions.$.status": result.status,
          "actions.$.externalId": result.externalId || null,
          "actions.$.error": result.error || null
        }
      }
    );
    // Only a message that really reached Slack counts. Conditional on TRIAGED so a slow
    // send can't undo an acknowledgement.
    if (action.type === "SLACK_MESSAGE" && result.status === "SENT") {
      await Case.updateOne({ _id: caseId, status: "TRIAGED" }, { status: "ACTION_SENT" });
    }
  }
}

export async function refreshDogStatus(dogId) {
  const [pending, waiting, acknowledged, resolved] = await Promise.all([
    DogEvent.exists({ dogId, "verification.status": "PENDING" }),
    Case.exists({ dogId, status: { $in: UNACKNOWLEDGED } }),
    Case.findOne({ dogId, status: "ACKNOWLEDGED" }).lean(),
    Case.exists({ dogId, status: "RESOLVED", route: { $ne: "ROUTINE_ONLY" } })
  ]);
  const dogosStatus = pending || waiting ? "NEEDS_REVIEW" : acknowledged ? "BEING_CHECKED" : resolved ? "RESOLVED" : "NORMAL";
  const open = await Case.findOne({ dogId, status: { $in: [...UNACKNOWLEDGED, "ACKNOWLEDGED"] } }).sort({ createdAt: -1 }).lean();
  await Dog.updateOne({ _id: dogId }, { dogosStatus, nextStep: open?.route || "ROUTINE_MONITORING" });
}
