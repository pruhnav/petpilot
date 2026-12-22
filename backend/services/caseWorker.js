// Background safety net: finishes interrupted work, retries failed alerts, and tells
// managers when nobody has acknowledged a case in time.
import Case from "../models/Case.js";
import Dog from "../models/Dog.js";
import DogEvent from "../models/DogEvent.js";
import { classifyRemark } from "./remarkClassifier.js";
import { UNACKNOWLEDGED, ackWindowMs, alertText, channelFor, deliverActions, openCaseForEvent } from "./caseService.js";

export const MAX_ESCALATIONS = 3;
const INTERRUPTED_AFTER_MS = 2 * 60_000;

/** Classifies a saved remark if needed, then opens its case. Safe to repeat. */
export async function processRemark(event) {
  if (!event.classification?.label) {
    event.classification = await classifyRemark(event.description);
    await event.save();
  }
  return openCaseForEvent(event);
}

async function recoverInterrupted(now) {
  const events = await DogEvent.find({
    "verification.status": { $in: ["HUMAN_REPORTED", "CONFIRMED", "CORRECTED"] },
    routing: null,
    updatedAt: { $lte: new Date(now - INTERRUPTED_AFTER_MS) }
  });
  for (const event of events) {
    await attempt(event._id, () =>
      event.verification.status === "HUMAN_REPORTED" ? processRemark(event) : openCaseForEvent(event)
    );
  }
}

async function escalateOverdue(now) {
  const overdue = await Case.find({
    status: { $in: UNACKNOWLEDGED },
    ackDueAt: { $ne: null, $lte: now },
    escalationCount: { $lt: MAX_ESCALATIONS }
  }).lean();

  for (const c of overdue) {
    await attempt(c._id, async () => {
      const dog = await Dog.findById(c.dogId).lean();
      const event = await DogEvent.findById(c.eventIds[0]).lean();
      const minutes = Math.round((now - c.createdAt) / 60_000);
      // Matching on the old deadline means only one worker escalates, and an
      // acknowledgement that just arrived wins.
      await Case.updateOne(
        { _id: c._id, status: { $in: UNACKNOWLEDGED }, ackDueAt: c.ackDueAt },
        {
          $set: { ackDueAt: new Date(now.getTime() + ackWindowMs(c.priority)) },
          $inc: { escalationCount: 1 },
          $push: {
            actions: {
              type: "SLACK_MESSAGE",
              team: "managers",
              escalation: true,
              channel: await channelFor(dog, "managers"),
              text: alertText(c, dog, event, `No one has acknowledged this after ${minutes} min`)
            }
          }
        }
      );
    });
  }
}

async function attempt(id, fn) {
  try {
    await fn();
  } catch (err) {
    console.error(`[caseWorker] ${id}:`, err.message); // one bad record must not block the rest
  }
}

export async function runCaseWorker(now = new Date()) {
  await recoverInterrupted(now);
  await escalateOverdue(now);
  const unsent = await Case.find({ "actions.status": { $in: ["PENDING", "FAILED"] } }, { _id: 1 }).lean();
  for (const c of unsent) await attempt(c._id, () => deliverActions(c._id));
}

export function startCaseWorker(intervalMs = 30_000) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    await attempt("run", () => runCaseWorker());
    running = false;
  };
  tick();
  return setInterval(tick, intervalMs);
}
