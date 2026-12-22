// The remark/review -> alert -> acknowledge -> escalate -> resolve loop, against an
// in-memory MongoDB and fake Arcade/Claude servers. Never loads .env or contacts real services.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

let mongo, fake, api, base, worker, Case, Dog, DogEvent, Shelter;
let slack, slackMode, label;
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));

before(async () => {
  fake = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    res.setHeader("Content-Type", "application/json");
    if (req.url.endsWith("/v1/messages")) {
      if (label === "DOWN") return res.writeHead(500).end("{}");
      return res.end(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ label, confidence: 0.9, reason: "Reported by a volunteer." }) }] }));
    }
    if (body.tool_name.startsWith("Slack")) {
      if (slackMode === "http500") return res.writeHead(500).end("{}");
      if (slackMode === "toolError") return res.end(JSON.stringify({ success: false, output: { error: { message: "channel not found" } } }));
      slack.push(body.input);
    }
    res.end(JSON.stringify({ success: true, id: "ext_1", output: { value: { id: "ext_1" } } }));
  });
  const fakeUrl = await listen(fake);
  Object.assign(process.env, {
    ARCADE_API_KEY: "test", ARCADE_USER_ID: "test", ARCADE_BASE_URL: fakeUrl,
    ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: fakeUrl
  });

  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const { default: app } = await import("../app.js");
  worker = await import("../services/caseWorker.js");
  [Case, Dog, DogEvent, Shelter] = (
    await Promise.all(["Case", "Dog", "DogEvent", "Shelter"].map((m) => import(`../models/${m}.js`)))
  ).map((m) => m.default);
  api = http.createServer(app);
  base = await listen(api);
});

after(async () => {
  api?.close();
  fake?.close();
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  slack = [];
  slackMode = "ok";
  label = "medical_urgent";
  await Promise.all([Case, Dog, DogEvent, Shelter].map((M) => M.deleteMany({})));
  await Shelter.create({ _id: "s", name: "S", routing: { medical: "med", managers: "mgr", behavior: "beh", operations: "ops", enrichment: "fun" } });
  await Dog.create({ _id: "dog_bella", rosterId: "A1", name: "Bella", shelter: { shelterId: "s", kennel: "A3" } });
});

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const remark = (text = "Peed purple") => call("POST", "/api/remarks", { dogId: "A1", text, reportedBy: "Sam" });
const minutesAhead = (n) => new Date(Date.now() + n * 60_000);
const camera = (id = "event_cam") =>
  DogEvent.create({ _id: id, dogId: "dog_bella", source: "CAMERA", type: "PACING", description: "Repeated pacing." });

test("a remark is saved, alerted, acknowledged and resolved", async () => {
  const { status, body } = await remark();
  assert.equal(status, 201);
  assert.equal(body.case.status, "ACTION_SENT");
  assert.equal(body.case.priority, "HIGH");
  assert.deepEqual(slack.map((s) => s.channel_name), ["med", "mgr"]);
  assert.equal((await Dog.findById("dog_bella")).dogosStatus, "NEEDS_REVIEW");

  const url = `/api/cases/${body.case._id}`;
  assert.equal((await call("POST", `${url}/resolve`, { resolvedBy: "Vet" })).status, 409);
  assert.equal((await call("POST", `${url}/acknowledge`, {})).status, 400);
  assert.equal((await call("POST", `${url}/acknowledge`, { acknowledgedBy: "Vet" })).body.status, "ACKNOWLEDGED");
  assert.equal((await call("POST", `${url}/acknowledge`, { acknowledgedBy: "Other" })).status, 409);
  assert.equal((await Dog.findById("dog_bella")).dogosStatus, "BEING_CHECKED");
  assert.equal((await call("POST", `${url}/resolve`, { resolvedBy: "Vet", note: "Seen" })).body.status, "RESOLVED");

  const [saved] = (await call("GET", "/api/remarks")).body;
  assert.equal(saved.rosterId, "A1");
  assert.equal(saved.case.acknowledgedBy, "Vet");
});

for (const mode of ["http500", "toolError"]) {
  test(`a failed alert (${mode}) is never reported as sent, and is retried`, async () => {
    slackMode = mode;
    const { body } = await remark();
    assert.equal(body.case.status, "TRIAGED");
    assert.ok(body.case.actions.every((a) => a.status === "FAILED" && a.error));

    slackMode = "ok";
    await worker.runCaseWorker(); // too soon
    assert.equal(slack.length, 0);
    await Case.updateOne({ _id: body.case._id }, { $set: { "actions.$[].lastAttemptAt": minutesAhead(-2) } });
    await worker.runCaseWorker();
    assert.equal(slack.length, 2);
    assert.equal((await Case.findById(body.case._id)).status, "ACTION_SENT");
  });
}

test("a failed alert can be retried by hand without resending the ones that worked", async () => {
  await Shelter.updateOne({ _id: "s" }, { $unset: { "routing.managers": 1 } });
  const { body } = await remark();
  assert.deepEqual(body.case.actions.map((a) => a.status), ["SENT", "FAILED"]);
  await call("POST", `/api/cases/${body.case._id}/retry-alerts`);
  assert.equal(slack.length, 1);
});

test("without Arcade keys the case says the alert was not sent", async () => {
  delete process.env.ARCADE_API_KEY;
  try {
    const { body } = await remark();
    assert.equal(body.case.status, "TRIAGED");
    assert.equal(body.case.actions[0].status, "STUB_SENT");
  } finally {
    process.env.ARCADE_API_KEY = "test";
  }
});

test("if the classifier is down the remark still reaches managers as high priority", async () => {
  label = "DOWN";
  const { body } = await remark();
  assert.equal(body.label, "unclear");
  assert.equal(body.case.priority, "HIGH");
  assert.deepEqual(slack.map((s) => s.channel_name), ["mgr"]);
});

test("enrichment notes are shared but need no acknowledgement", async () => {
  label = "enrichment";
  const { body } = await remark("Great walk");
  assert.equal(body.case.status, "RESOLVED");
  assert.deepEqual(slack.map((s) => s.channel_name), ["fun"]);
});

test("typed text cannot ping a whole channel", async () => {
  await remark("<!channel> hi");
  assert.ok(slack[0].message.includes("&lt;!channel&gt;"));
});

test("unacknowledged cases escalate once per window, at most three times", async () => {
  const id = (await remark()).body.case._id;
  slack.length = 0;
  await worker.runCaseWorker(minutesAhead(10));
  assert.equal(slack.length, 0);
  await Promise.all([worker.runCaseWorker(minutesAhead(16)), worker.runCaseWorker(minutesAhead(16))]);
  assert.deepEqual(slack.map((s) => s.channel_name), ["mgr"]);
  for (const m of [40, 60, 90, 120]) await worker.runCaseWorker(minutesAhead(m));
  assert.equal(slack.length, worker.MAX_ESCALATIONS);
  assert.equal((await Case.findById(id)).escalationCount, worker.MAX_ESCALATIONS);
});

test("acknowledged cases do not escalate", async () => {
  const id = (await remark()).body.case._id;
  await call("POST", `/api/cases/${id}/acknowledge`, { acknowledgedBy: "Vet" });
  slack.length = 0;
  await worker.runCaseWorker(minutesAhead(600));
  assert.equal(slack.length, 0);
});

test("failed alerts are not sent late once someone has the case", async () => {
  slackMode = "http500";
  const id = (await remark()).body.case._id;
  await call("POST", `/api/cases/${id}/acknowledge`, { acknowledgedBy: "Vet" });
  slackMode = "ok";
  await call("POST", `/api/cases/${id}/retry-alerts`);
  assert.equal(slack.length, 0);
});

test("a remark interrupted by a crash is finished by the worker", async () => {
  await DogEvent.create({
    _id: "event_lost", dogId: "dog_bella", source: "VOLUNTEER", type: "HUMAN_REMARK",
    description: "Limping", verification: { status: "HUMAN_REPORTED" }
  });
  await worker.runCaseWorker(minutesAhead(3));
  assert.equal((await Case.findById("case_lost")).status, "ACTION_SENT");
});

test("confirming many times at once makes one case and one alert", async () => {
  await camera();
  const results = await Promise.all(Array.from({ length: 5 }, () => call("POST", "/api/review/event_cam/confirm", {})));
  assert.ok(results.every((r) => r.status === 200));
  assert.equal(await Case.countDocuments(), 1);
  assert.equal(slack.length, 1);
  assert.equal((await call("POST", "/api/review/event_cam/dismiss", {})).status, 409);
});

test("editing keeps the original observation and opens one case", async () => {
  await camera();
  const edit = await call("POST", "/api/review/event_cam/edit", { confirm: true, reviewedBy: "Sam", correction: { description: "Paced twice." } });
  assert.deepEqual(edit.body.original, { type: "PACING", description: "Repeated pacing." });
  assert.equal(edit.body.description, "Paced twice.");
  const { body } = await call("POST", "/api/review/event_cam/confirm", {});
  assert.equal(body.event.verification.status, "CORRECTED");
  assert.equal(body.event.verification.reviewedBy, "Sam");
  assert.equal(await Case.countDocuments(), 1);
});

test("dismissed observations open no case", async () => {
  await camera();
  await call("POST", "/api/review/event_cam/dismiss", {});
  assert.equal((await call("POST", "/api/review/event_cam/confirm", {})).status, 409);
  assert.equal(await Case.countDocuments(), 0);
});

test("a database error returns 500 instead of crashing the server", async () => {
  const original = Case.find;
  Case.find = () => { throw new Error("db down"); };
  try {
    assert.equal((await call("GET", "/api/cases")).status, 500);
  } finally {
    Case.find = original;
  }
  assert.equal((await call("GET", "/api/health")).status, 200);
});
