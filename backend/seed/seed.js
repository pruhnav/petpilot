import "dotenv/config";
import mongoose from "mongoose";
import Dog from "../models/Dog.js";
import MedicalRecord from "../models/MedicalRecord.js";
import Shelter from "../models/Shelter.js";
import DogEvent from "../models/DogEvent.js";
import Case from "../models/Case.js";
import CareEvent from "../models/CareEvent.js";

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017/dogos";

const SHELTER = {
  _id: "petzen_demo",
  name: "PetZen Demo Shelter",
  rooms: [{ id: "room_A", cameraId: "camera_01", kennels: ["A1", "A2", "A3", "A4", "A5", "A6", "A7"] }],
  routing: { medical: "all-petpilot-demo", behavior: "all-petpilot-demo", operations: "all-petpilot-demo", managers: "all-petpilot-demo", enrichment: "all-petpilot-demo" }
};

// Relative dates, so "yesterday's procedure" stays true whenever the demo is seeded.
const daysFromNow = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

// Canonical 7 (CLAUDE.md section 6). Do not change these IDs without telling the whole team.
const DOGS = [
  {
    _id: "dog_bella", rosterId: "A0492501", name: "Bella", breed: "Labrador Mix", age: 4, sex: "female", kennel: "A3",
    medical: {
      vaccinations: [{ type: "Rabies", lastDate: daysFromNow(-362), nextDue: daysFromNow(3), status: "DUE_SOON" }],
      procedures: [{ name: "Minor procedure", date: daysFromNow(-1), status: "COMPLETED" }]
    }
  },
  {
    _id: "dog_bruno", rosterId: "A0491877", name: "Bruno", breed: "Boxer Mix", age: 5, sex: "male", kennel: "A1",
    medical: { vaccinations: [{ type: "Rabies", lastDate: daysFromNow(-360), nextDue: daysFromNow(5), status: "DUE_SOON" }] }
  },
  { _id: "dog_milo", rosterId: "A0492502", name: "Milo", breed: "Beagle Mix", age: 3, sex: "male", kennel: "A2", medical: {} },
  { _id: "dog_luna", rosterId: "A0492503", name: "Luna", breed: "Shepherd Mix", age: 5, sex: "female", kennel: "A4", medical: {}, inFoster: true },
  { _id: "dog_charlie", rosterId: "A0492504", name: "Charlie", breed: "Golden Retriever Mix", age: 2, sex: "male", kennel: "A5", medical: {} },
  { _id: "dog_coco", rosterId: "A0492505", name: "Coco", breed: "Poodle Mix", age: 6, sex: "female", kennel: "A6", medical: {} },
  { _id: "dog_max", rosterId: "A0492506", name: "Max", breed: "Mixed Breed", age: 4, sex: "male", kennel: "A7", medical: {} }
];

// The rest of the front-end roster, so a remark can be saved against any dog on screen.
const ROSTER_DOGS = [
  { _id: "dog_marlowe", rosterId: "A0492181", name: "Marlowe", breed: "Shepherd Mix", age: 2, kennel: "F-114", medical: {}, inFoster: true },
  { _id: "dog_pilar", rosterId: "A0492044", name: "Pilar", breed: "Border Collie Mix", age: 0, kennel: "F-207", medical: {}, inFoster: true },
  { _id: "dog_juniper", rosterId: "A0492310", name: "Juniper", breed: "Beagle", age: 0, kennel: "F-301", medical: {}, inFoster: true },
  { _id: "dog_otis", rosterId: "A0491654", name: "Otis", breed: "Rottweiler Mix", age: 3, kennel: "F-118", medical: {}, inFoster: true },
  { _id: "dog_sable", rosterId: "A0492255", name: "Sable", breed: "Labrador Retriever", age: 6, kennel: "F-140", medical: {}, inFoster: true },
  { _id: "dog_fig", rosterId: "A0492402", name: "Fig", breed: "Dachshund", age: 1, kennel: "F-402", medical: {}, inFoster: true },
  { _id: "dog_winnie", rosterId: "A0491990", name: "Winnie", breed: "Husky Mix", age: 4, kennel: "C-04", medical: {}, inFoster: false },
  { _id: "dog_dashiell", rosterId: "A0492126", name: "Dashiell", breed: "Terrier Mix", age: 1, kennel: "F-165", medical: {}, inFoster: true }
];

async function run() {
  await mongoose.connect(MONGODB_URI);
  console.log("Connected:", MONGODB_URI);

  await Promise.all([
    Dog.deleteMany({}),
    MedicalRecord.deleteMany({}),
    Shelter.deleteMany({}),
    DogEvent.deleteMany({}),
    Case.deleteMany({}),
    CareEvent.deleteMany({})
  ]);

  await Shelter.create(SHELTER);

  for (const d of [...DOGS, ...ROSTER_DOGS]) {
    await Dog.create({
      _id: d._id,
      rosterId: d.rosterId,
      name: d.name,
      breed: d.breed,
      age: d.age,
      sex: d.sex,
      photoUrl: `/dogs/${d._id.replace("dog_", "")}.jpg`,
      shelter: {
        shelterId: "petzen_demo",
        room: "room_A",
        kennel: d.kennel,
        status: d.inFoster ? "IN_FOSTER" : "IN_SHELTER",
        lastVerifiedLocationAt: new Date()
      },
      care: { foodSchedule: ["08:00", "17:00"], walkSchedule: ["10:00", "16:00"] },
      dogosStatus: "NORMAL",
      nextStep: "ROUTINE_MONITORING"
    });

    await MedicalRecord.create({
      _id: `med_${d._id.replace("dog_", "")}`,
      dogId: d._id,
      vaccinations: d.medical.vaccinations || [],
      procedures: d.medical.procedures || [],
      medications: [],
      restrictions: [],
      clinicalNotes: []
    });
  }

  // Hero + location-conflict demo data, precomputed per CLAUDE.md's fallback guidance (F16)
  // so the Truth Queue has real content without a live vision pipeline running yet.
  await DogEvent.create([
    {
      _id: "event_bella_food",
      dogId: "dog_bella",
      source: "CAMERA",
      type: "FOOD_INTERACTION_MISSING",
      confidence: 0.83,
      description: "Food interaction was not observed during Bella's expected breakfast window.",
      evidence: { videoSource: "youtube_demo_1", startTime: 121, endTime: 151, trackId: 4 }
    },
    {
      _id: "event_bella_activity",
      dogId: "dog_bella",
      source: "CAMERA",
      type: "PROLONGED_INACTIVITY",
      confidence: 0.71,
      description: "Bella's morning activity differed from her recent routine.",
      evidence: { videoSource: "youtube_demo_1", startTime: 300, endTime: 340, trackId: 4 }
    },
    {
      _id: "event_max_location",
      dogId: "dog_max",
      source: "CAMERA",
      type: "LOCATION_MISMATCH",
      confidence: 0.79,
      description: "Max was not observed in kennel A7; a volunteer reports him near the medical wing.",
      evidence: { videoSource: "youtube_demo_2", startTime: 40, endTime: 70, trackId: 2 }
    }
  ]);

  await Dog.updateMany({ _id: { $in: ["dog_bella", "dog_max"] } }, { dogosStatus: "NEEDS_REVIEW" });

  console.log("Seed complete: 1 shelter, 15 dogs, medical records, 3 pending observations.");
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
