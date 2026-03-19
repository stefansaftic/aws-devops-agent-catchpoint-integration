/**
 * Mock Catchpoint "Improved" (Resolved) Alert Sender
 *
 * This script simulates Catchpoint sending an "Improved" alert webhook,
 * which indicates that a previously triggered alert has been resolved.
 *
 * The Lambda will forward this as action: "resolved" to DevOps Agent.
 *
 * Usage:
 *   node mock/send-catchpoint-improved-alert.mjs
 *
 * Lifecycle test:
 *   1. npm run mock:send    → Creates investigation (Critical alert, severity 1)
 *   2. npm run mock:resolve → Sends resolved event (Improved alert, severity 3)
 */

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
  // .env file not found – that's fine, rely on environment variables
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const API_GATEWAY_URL = process.env.API_GATEWAY_URL;
const BASIC_AUTH_USERNAME = process.env.BASIC_AUTH_USERNAME || '';
const BASIC_AUTH_PASSWORD = process.env.BASIC_AUTH_PASSWORD || '';

if (!API_GATEWAY_URL) {
  console.error('ERROR: API_GATEWAY_URL environment variable is required.');
  console.error('Set it via .env file or: API_GATEWAY_URL=https://... node mock/send-catchpoint-improved-alert.mjs');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Mock Catchpoint "Improved" Alert Payload
//
// Catchpoint Notification Level 3 = Improved (alert resolved)
// Same testId as the Critical alert to correlate with the original investigation
// ---------------------------------------------------------------------------
const catchpointAlert = {
  Source: 'CatchPoint',
  severity: '3',
  alertType: 'Improved',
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
    'Alert type: Improved',
    '',
    'The alert condition has been resolved. Test metrics have returned to normal thresholds.',
    '',
    'Test properties: https://portal.catchpoint.com/ui/tests/142857',
    '',
    `Test time of run / Test time of alert (Central Time): ${new Date().toISOString()} / ${new Date().toISOString()}`,
  ].join('\n'),
};

// ---------------------------------------------------------------------------
// Send the alert
// ---------------------------------------------------------------------------
console.log('=== Mock Catchpoint Improved (Resolved) Alert Sender ===');
console.log(`Target URL: ${API_GATEWAY_URL}`);
console.log('');
console.log('This simulates Catchpoint sending an "Improved" notification');
console.log('(severity 3 = resolved). The Lambda will forward this to');
console.log('DevOps Agent with action: "resolved" and priority: "LOW".');
console.log('');
console.log('Payload:');
console.log(JSON.stringify(catchpointAlert, null, 2));
console.log('');

const payload = JSON.stringify(catchpointAlert);

const headers = {
  'Content-Type': 'application/json',
};

if (BASIC_AUTH_USERNAME && BASIC_AUTH_PASSWORD) {
  const credentials = Buffer.from(`${BASIC_AUTH_USERNAME}:${BASIC_AUTH_PASSWORD}`).toString('base64');
  headers['Authorization'] = `Basic ${credentials}`;
  console.log(`Basic Auth: enabled (username: ${BASIC_AUTH_USERNAME})`);
} else {
  console.log('Basic Auth: disabled (no credentials configured)');
}
console.log('');

try {
  const response = await fetch(API_GATEWAY_URL, {
    method: 'POST',
    headers,
    body: payload,
  });

  const responseText = await response.text();

  console.log(`Response Status: ${response.status}`);
  console.log('Response Body:');
  try {
    console.log(JSON.stringify(JSON.parse(responseText), null, 2));
  } catch {
    console.log(responseText);
  }
} catch (error) {
  console.error('Failed to send alert:', error.message);
  process.exit(1);
}
