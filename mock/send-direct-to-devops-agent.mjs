/**
 * Direct DevOps Agent Webhook Test
 *
 * This script simulates what the Lambda function does:
 * 1. Creates a mock Catchpoint alert
 * 2. Transforms it into the DevOps Agent format
 * 3. Signs it with HMAC-SHA256 (Version 1)
 * 4. Sends it directly to the DevOps Agent webhook
 *
 * Usage:
 *   node mock/send-direct-to-devops-agent.mjs
 *
 * Reads DEVOPS_AGENT_WEBHOOK_URL and DEVOPS_AGENT_WEBHOOK_SECRET from .env
 */

import crypto from 'crypto';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

// ---------------------------------------------------------------------------
// Load .env file (simple parser, no dependencies)
// ---------------------------------------------------------------------------
const __dirname = dirname(fileURLToPath(import.meta.url));
try {
  const envPath = resolve(__dirname, '..', '.env');
  const envContent = readFileSync(envPath, 'utf8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
} catch {
  // .env file not found
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const WEBHOOK_URL = process.env.DEVOPS_AGENT_WEBHOOK_URL;
const WEBHOOK_SECRET = process.env.DEVOPS_AGENT_WEBHOOK_SECRET;

if (!WEBHOOK_URL || !WEBHOOK_SECRET) {
  console.error('ERROR: DEVOPS_AGENT_WEBHOOK_URL and DEVOPS_AGENT_WEBHOOK_SECRET are required.');
  console.error('Set them in .env file or as environment variables.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Mock Catchpoint alert (same as send-catchpoint-alert.mjs)
// ---------------------------------------------------------------------------
const catchpointAlert = {
  Source: 'CatchPoint',
  severity: '1',
  alertType: 'Critical',
  time_of_event: new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ''),
  monitorType: 'Chrome',
  testName: 'Homepage Load Test',
  testId: '142857',
  testUrl: 'https://www.example.com',
  testPath: '/homepage',
  testLink: 'https://portal.catchpoint.com/ui/tests/142857',
  productName: 'Web Application',
  clientId: '98765',
  productId: '54321',
  nodeName: 'New York, NY - Level3',
  nodeClientServerAddress: '203.0.113.10',
  nodeServerAddress: '198.51.100.25',
  Labels: 'production,web,critical-path',
  addtionalInformation: [
    'Test initial URL: https://www.example.com',
    '',
    'Alert type: Warning',
    '',
    'Scatter Chart: https://portal.catchpoint.com/ui/charts/scatter/142857',
    '',
    'Waterfall Chart: https://portal.catchpoint.com/ui/charts/waterfall/142857',
    '',
    'Test properties: https://portal.catchpoint.com/ui/tests/142857',
    '',
    `Test time of run / Test time of alert (Central Time): ${new Date().toISOString()} / ${new Date().toISOString()}`,
  ].join('\n'),
};

// ---------------------------------------------------------------------------
// Transform to DevOps Agent format (same logic as Lambda)
//
// Catchpoint Notification Levels:
//   0 = Warning  → HIGH priority, action: created
//   1 = Critical → CRITICAL priority, action: created
//   2 = System Internal → skipped
//   3 = Improved → LOW priority, action: resolved
// ---------------------------------------------------------------------------
const CATCHPOINT_LEVELS = {
  0: { priority: 'HIGH', action: 'created' },
  1: { priority: 'CRITICAL', action: 'created' },
  3: { priority: 'LOW', action: 'resolved' },
};

const alertType = catchpointAlert.alertType || 'Unknown';
const testName = catchpointAlert.testName || 'Unknown Test';
const monitorType = catchpointAlert.monitorType || 'Unknown';
const testId = catchpointAlert.testId || 'unknown';
const nodeName = catchpointAlert.nodeName || 'unknown';

const severityLevel = parseInt(catchpointAlert.severity, 10) || 0;
const mapping = CATCHPOINT_LEVELS[severityLevel] || { priority: 'HIGH', action: 'created' };

const eventTimestamp = catchpointAlert.time_of_event
  ? new Date(catchpointAlert.time_of_event).toISOString()
  : new Date().toISOString();

// Use testId as stable incident ID so "Improved" alerts can resolve the original incident
const incidentId = `catchpoint-${testId}`;

// Differentiate title and description based on action
let title;
let description;

if (mapping.action === 'resolved') {
  title = `✅ CatchPoint Resolved: ${alertType} - ${testName} (${monitorType})`;
  description = [
    `Alert RESOLVED for test "${testName}" (ID: ${testId}).`,
    `Test metrics have returned to normal thresholds.`,
    '',
    `Alert Type: ${alertType}`,
    `Monitor Type: ${monitorType}`,
    `Node: ${nodeName}`,
    '',
    catchpointAlert.addtionalInformation || '',
  ].join('\n');
} else if (mapping.action === 'closed') {
  title = `🔒 CatchPoint Closed: ${alertType} - ${testName} (${monitorType})`;
  description = [
    `Alert CLOSED for test "${testName}" (ID: ${testId}).`,
    `The alert has been closed.`,
    '',
    `Alert Type: ${alertType}`,
    `Monitor Type: ${monitorType}`,
    `Node: ${nodeName}`,
    '',
    catchpointAlert.addtionalInformation || '',
  ].join('\n');
} else {
  title = `🚨 CatchPoint Alert: ${alertType} - ${testName} (${monitorType})`;
  description = [
    `Alert TRIGGERED for test "${testName}" (ID: ${testId}).`,
    '',
    `Alert Type: ${alertType}`,
    `Monitor Type: ${monitorType}`,
    `Node: ${nodeName}`,
    '',
    catchpointAlert.addtionalInformation || '',
  ].join('\n');
}

const devOpsAgentPayload = {
  eventType: 'incident',
  incidentId,
  action: mapping.action,
  priority: mapping.priority,
  title,
  description,
  timestamp: eventTimestamp,
  service: catchpointAlert.productName || 'CatchPoint',
  data: {
    metadata: {
      ...catchpointAlert,
      _source: 'catchpoint',
    },
  },
};

// ---------------------------------------------------------------------------
// Sign with HMAC-SHA256 and send
// ---------------------------------------------------------------------------
const payload = JSON.stringify(devOpsAgentPayload);
const timestamp = new Date().toISOString();
const hmac = crypto.createHmac('sha256', WEBHOOK_SECRET);
hmac.update(`${timestamp}:${payload}`, 'utf8');
const signature = hmac.digest('base64');

console.log('=== Direct DevOps Agent Webhook Test ===');
console.log(`Target URL: ${WEBHOOK_URL}`);
console.log(`Timestamp: ${timestamp}`);
console.log(`Signature: ${signature}`);
console.log('');
console.log('Payload:');
console.log(JSON.stringify(devOpsAgentPayload, null, 2));
console.log('');

try {
  const response = await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-amzn-event-timestamp': timestamp,
      'x-amzn-event-signature': signature,
    },
    body: payload,
  });

  const responseText = await response.text();

  console.log(`Response Status: ${response.status}`);
  console.log('Response Headers:', Object.fromEntries(response.headers.entries()));
  console.log('Response Body:');
  try {
    console.log(JSON.stringify(JSON.parse(responseText), null, 2));
  } catch {
    console.log(responseText);
  }
} catch (error) {
  console.error('Failed to send to DevOps Agent:', error.message);
  process.exit(1);
}
