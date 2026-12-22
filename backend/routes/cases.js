import { createRouter } from "../lib/router.js";
import Case from "../models/Case.js";
import Dog from "../models/Dog.js";
import DogEvent from "../models/DogEvent.js";
import { UNACKNOWLEDGED, deliverActions, refreshDogStatus } from "../services/caseService.js";

const router = createRouter();

router.get("/", async (req, res) => {
  const cases = await Case.find().sort({ createdAt: -1 }).lean();
  const [dogs, events] = await Promise.all([
    Dog.find({ _id: { $in: cases.map((c) => c.dogId) } }).lean(),
    DogEvent.find({ _id: { $in: cases.flatMap((c) => c.eventIds) } }).lean()
  ]);
  const dogById = new Map(dogs.map((d) => [d._id, d]));
  const eventById = new Map(events.map((e) => [e._id, e]));
  res.json(cases.map((c) => ({ ...c, dog: dogById.get(c.dogId) || null, event: eventById.get(c.eventIds[0]) || null })));
});

router.get("/:caseId", async (req, res) => {
  const caseDoc = await Case.findById(req.params.caseId).lean();
  if (!caseDoc) return res.status(404).json({ error: "Case not found" });
  res.json(caseDoc);
});

// Moves a case forward only from an allowed state, so stale screens can't rewind it.
async function transition(req, res, from, update, problem) {
  const caseDoc = await Case.findOneAndUpdate({ _id: req.params.caseId, status: { $in: from } }, update, { new: true });
  if (!caseDoc) {
    const current = await Case.findById(req.params.caseId).lean();
    if (!current) return res.status(404).json({ error: "Case not found" });
    return res.status(409).json({ error: problem(current), case: current });
  }
  await refreshDogStatus(caseDoc.dogId);
  res.json(caseDoc);
}

router.post("/:caseId/acknowledge", async (req, res) => {
  const acknowledgedBy = String(req.body.acknowledgedBy || "").trim();
  if (!acknowledgedBy) return res.status(400).json({ error: "acknowledgedBy is required" });
  await transition(
    req, res, UNACKNOWLEDGED,
    { status: "ACKNOWLEDGED", acknowledgedBy, acknowledgedAt: new Date(), ackDueAt: null },
    (c) => (c.acknowledgedBy ? `Already acknowledged by ${c.acknowledgedBy}` : `Case is ${c.status}`)
  );
});

router.post("/:caseId/resolve", async (req, res) => {
  const resolvedBy = String(req.body.resolvedBy || "").trim();
  if (!resolvedBy) return res.status(400).json({ error: "resolvedBy is required" });
  await transition(
    req, res, ["ACKNOWLEDGED"],
    { status: "RESOLVED", resolvedBy, resolvedAt: new Date(), resolutionNote: String(req.body.note || "").trim() || null },
    (c) => (c.status === "RESOLVED" ? "Already resolved" : "Someone must acknowledge this case before it can be resolved")
  );
});

router.post("/:caseId/retry-alerts", async (req, res) => {
  if (!(await Case.exists({ _id: req.params.caseId }))) return res.status(404).json({ error: "Case not found" });
  await deliverActions(req.params.caseId, { force: true });
  res.json(await Case.findById(req.params.caseId).lean());
});

export default router;
