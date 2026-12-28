import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * Lightweight funnel & onboarding tracking event (seller, rider, customer).
 * Used for screen-view drop-off counts and server-side onboarding/checkout milestones.
 */
const funnelEventSchema = new Schema(
  {
    app: { type: String, enum: ['seller', 'rider', 'customer', 'legal'], required: true },
    platform: { type: String, enum: ['web', 'mobile', 'server'], default: 'server' },
    event: { type: String, required: true, trim: true, maxlength: 64 },
    sessionId: { type: String, trim: true, maxlength: 96 },
    actorId: { type: Schema.Types.ObjectId },
    meta: { type: Schema.Types.Mixed },
  },
  { timestamps: true },
);

funnelEventSchema.index({ app: 1, event: 1, createdAt: -1 });
funnelEventSchema.index({ createdAt: -1 });

const FunnelEvent = model('FunnelEvent', funnelEventSchema);
export default FunnelEvent;
