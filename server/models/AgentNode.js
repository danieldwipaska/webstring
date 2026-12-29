import mongoose from 'mongoose';

const peripheralStatusSchema = new mongoose.Schema(
  {
    slot: { type: String, required: true },
    kind: { type: String, default: 'peripheral' },
    label: { type: String, default: '' },
    path: { type: String, default: '' },
    connected: { type: Boolean, default: false },
    writable: { type: Boolean, default: false },
    error: { type: String, default: '' },
    lastCheckedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const agentNodeSchema = new mongoose.Schema(
  {
    nodeId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['online', 'degraded', 'offline'],
      default: 'online',
    },
    lastSeen: {
      type: Date,
      default: Date.now,
    },
    offlineNotified: {
      type: Boolean,
      default: false,
    },
    appDownNotified: {
      type: Boolean,
      default: false,
    },
    lastAppAlertStatus: {
      type: String,
      default: '',
    },
    lastHeartbeatIp: {
      type: String,
      default: '',
    },
    system: {
      cpuLoad: { type: Number, default: 0 },
      cpuTempC: { type: Number, default: null },
      memoryUsedMb: { type: Number, default: 0 },
      memoryTotalMb: { type: Number, default: 0 },
      memoryPercentage: { type: Number, default: 0 },
      diskUsedGb: { type: Number, default: 0 },
      diskTotalGb: { type: Number, default: 0 },
      diskPercentage: { type: Number, default: 0 },
      uptimeSeconds: { type: Number, default: 0 },
      hostname: { type: String, default: '' },
      platform: { type: String, default: '' },
      arch: { type: String, default: '' },
    },
    app: {
      name: { type: String, default: 'Remote Agent' },
      version: { type: String, default: '' },
      uptimeSeconds: { type: Number, default: 0 },
      totalPrints: { type: Number, default: 0 },
      failedPrints: { type: Number, default: 0 },
      lastPrintAt: { type: Date, default: null },
      lastPrintError: { type: String, default: '' },
      healthStatus: { type: String, default: 'unknown', maxlength: 32 },
      lastError: { type: String, default: '', maxlength: 500 },
      metrics: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    printers: {
      type: [peripheralStatusSchema],
      default: [],
    },
    peripherals: {
      type: [peripheralStatusSchema],
      default: [],
    },
  },
  { timestamps: true }
);

export const AgentNode = mongoose.model('AgentNode', agentNodeSchema);
