import { createRouter } from "../lib/router.js";
import { nanoid } from "nanoid";
import Dog from "../models/Dog.js";
import DogEvent from "../models/DogEvent.js";
import Case from "../models/Case.js";
import { processRemark } from "../services/caseWorker.js";

const router = createRouter();

function toRemark(event, caseDoc, dog) {
  return {
    _id: event._id,
    dogId: event.dogId,
    rosterId: dog?.rosterId || null,
    text: event.description,
    reportedBy: event.reportedBy,
    timestamp: event.timestamp,
    label: event.classification?.label || null,
    reason: event.classification?.reason || "",
    case: caseDoc || null
  };
}

router.get("/", async (req, res) => {
  const events = await DogEvent.find({ "verification.status": "HUMAN_REPORTED" }).sort({ timestamp: -1 }).limit(500).lean();
  const [dogs, cases] = await Promise.all([
    Dog.find({ _id: { $in: events.map((e) => e.dogId) } }).lean(),
    Case.find({ eventIds: { $in: events.map((e) => e._id) } }).lean()
  ]);
  const dogById = new Map(dogs.map((d) => [d._id, d]));
  const caseByEvent = new Map(cases.flatMap((c) => c.eventIds.map((id) => [id, c])));
  res.json(events.map((e) => toRemark(e, caseByEvent.get(e._id), dogById.get(e.dogId))));
});

// dogId may be the DogOS id (dog_bella) or the shelter's own animal number (A0492501).
router.post("/", async (req, res) => {
  const text = String(req.body.text || "").trim();
  const reportedBy = String(req.body.reportedBy || "").trim();
  const dogId = String(req.body.dogId || "");
  if (!text || !reportedBy || !dogId) return res.status(400).json({ error: "dogId, text and reportedBy are required" });
  if (text.length > 4000) return res.status(400).json({ error: "Remark is too long (4000 characters max)" });

  const dog = await Dog.findOne({ $or: [{ _id: dogId }, { rosterId: dogId }] }).lean();
  if (!dog) return res.status(404).json({ error: "Dog not found" });

  // Saved before anything that can fail. From here on the remark can't be lost.
  const event = await DogEvent.create({
    _id: `event_${nanoid(10)}`,
    dogId: dog._id,
    source: dog.shelter.status === "IN_FOSTER" ? "FOSTER" : "VOLUNTEER",
    type: "HUMAN_REMARK",
    description: text,
    reportedBy,
    verification: { status: "HUMAN_REPORTED" }
  });

  let caseDoc = null;
  try {
    caseDoc = await processRemark(event);
  } catch (err) {
    console.error(`[remarks] ${event._id} saved but not routed yet; the worker will retry:`, err.message);
  }
  res.status(201).json(toRemark(event, caseDoc, dog));
});

export default router;
