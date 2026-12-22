import { createRouter } from "../lib/router.js";
import Dog from "../models/Dog.js";
import DogEvent from "../models/DogEvent.js";
import { openCaseForEvent, refreshDogStatus } from "../services/caseService.js";

const router = createRouter();

router.get("/", async (req, res) => {
  const events = await DogEvent.find({ "verification.status": "PENDING" }).sort({ timestamp: -1 }).lean();
  const dogs = await Dog.find({ _id: { $in: [...new Set(events.map((e) => e.dogId))] } }).lean();
  const dogById = Object.fromEntries(dogs.map((d) => [d._id, d]));
  res.json(events.map((e) => ({ ...e, dog: dogById[e.dogId] || null })));
});

// Applies a review decision only while the event is still pending.
function review(req, status, extra = {}) {
  return DogEvent.findOneAndUpdate(
    { _id: req.params.eventId, "verification.status": "PENDING" },
    {
      ...extra,
      "verification.status": status,
      "verification.reviewedBy": req.body.reviewedBy || "volunteer",
      "verification.reviewedAt": new Date()
    },
    { new: true }
  );
}

// Safe to repeat: a second confirm returns the case the first one opened.
router.post("/:eventId/confirm", async (req, res) => {
  const event = (await review(req, "CONFIRMED")) || (await DogEvent.findById(req.params.eventId));
  if (!event) return res.status(404).json({ error: "Event not found" });
  if (event.verification.status === "DISMISSED") return res.status(409).json({ error: "This observation was already dismissed" });

  const caseDoc = await openCaseForEvent(event);
  res.json({ event: await DogEvent.findById(event._id), case: caseDoc });
});

router.post("/:eventId/dismiss", async (req, res) => {
  const event = await review(req, "DISMISSED");
  if (!event) {
    const current = await DogEvent.findById(req.params.eventId);
    if (!current) return res.status(404).json({ error: "Event not found" });
    if (current.verification.status === "DISMISSED") return res.json(current);
    return res.status(409).json({ error: "This observation was already confirmed" });
  }
  await refreshDogStatus(event.dogId);
  res.json(event);
});

// Stores the correction and keeps what the AI first reported in `original`.
// confirm:true also confirms the corrected event and opens its case.
router.post("/:eventId/edit", async (req, res) => {
  const current = await DogEvent.findById(req.params.eventId).lean();
  if (!current) return res.status(404).json({ error: "Event not found" });

  const { correction, confirm } = req.body;
  const changes = { "verification.correction": correction || null };
  if (confirm && correction) {
    changes.original = { type: current.type, description: current.description };
    if (correction.type) changes.type = correction.type;
    if (correction.description) changes.description = correction.description;
  }
  const event = await review(req, confirm ? "CORRECTED" : "PENDING", changes);
  if (!event) return res.status(409).json({ error: "This observation was already reviewed" });

  if (confirm) await openCaseForEvent(event);
  res.json(await DogEvent.findById(event._id));
});

export default router;
