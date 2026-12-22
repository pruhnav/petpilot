import mongoose from "mongoose";

const { Schema } = mongoose;

const CaseSchema = new Schema(
  {
    _id: { type: String },
    dogId: { type: String, required: true, index: true },
    eventIds: { type: [String], default: [] },
    status: {
      type: String,
      enum: [
        "DETECTED",
        "PENDING_REVIEW",
        "CONFIRMED",
        "TRIAGED",
        "ACTION_SENT",
        "ACKNOWLEDGED",
        "RESOLVED",
        "DISMISSED"
      ],
      default: "CONFIRMED",
      index: true
    },
    route: {
      type: String,
      enum: ["ROUTINE_ONLY", "VOLUNTEER_REVIEW", "SHELTER_MEDICINE", "BEHAVIOR", "OPERATIONS"],
      default: null
    },
    priority: { type: String, enum: ["LOW", "MEDIUM", "HIGH"], default: "MEDIUM" },
    context: {
      summary: { type: String, default: "" }
    },
    actions: {
      type: [
        {
          type: { type: String },
          // STUB_SENT = Arcade isn't configured, so it was only logged. FAILED = tried and not delivered.
          status: { type: String, enum: ["PENDING", "SENT", "STUB_SENT", "FAILED"], default: "PENDING" },
          team: { type: String, default: null },
          channel: { type: String, default: null },
          text: { type: String, default: "" },
          escalation: { type: Boolean, default: false },
          scheduledFor: { type: Date, default: null },
          attempts: { type: Number, default: 0 },
          lastAttemptAt: { type: Date, default: null },
          error: { type: String, default: null },
          externalId: { type: String, default: null },
          createdAt: { type: Date, default: Date.now }
        }
      ],
      default: []
    },
    ackDueAt: { type: Date, default: null, index: true },
    escalationCount: { type: Number, default: 0 },
    acknowledgedBy: { type: String, default: null },
    acknowledgedAt: { type: Date, default: null },
    resolvedBy: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
    resolutionNote: { type: String, default: null }
  },
  { timestamps: true }
);

export default mongoose.model("Case", CaseSchema, "cases");
