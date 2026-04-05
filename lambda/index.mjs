import crypto from 'crypto';

// ---------------------------------------------------------------------------
// Environment variables (set via CloudFormation / Lambda configuration)
// ---------------------------------------------------------------------------
const DEVOPS_AGENT_WEBHOOK_URL = process.env.DEVOPS_AGENT_WEBHOOK_URL;
const DEVOPS_AGENT_WEBHOOK_SECRET = process.env.DEVOPS_AGENT_WEBHOOK_SECRET;
const BASIC_AUTH_USERNAME = process.env.BASIC_AUTH_USERNAME;
const BASIC_AUTH_PASSWORD = process.env.BASIC_AUTH_PASSWORD;

// Alert forwarding flags (which Catchpoint notification levels to forward)
const FORWARD_WARNINGS = process.env.FORWARD_WARNINGS !== 'false'; // default: true
const FORWARD_CRITICAL = process.env.FORWARD_CRITICAL !== 'false'; // default: true
const FORWARD_IMPROVED = process.env.FORWARD_IMPROVED !== 'false'; // default: true

// Maximum allowed payload size (256 KB)
const MAX_PAYLOAD_SIZE = 256 * 1024;

// ---------------------------------------------------------------------------
// Catchpoint Notification Level Definitions
//
// From Catchpoint docs:
//   Level 0 = Warning
//   Level 1 = Critical
//   Level 2 = System Internal (always skipped)
//   Level 3 = Improved (alert resolved)
// ---------------------------------------------------------------------------
const CATCHPOINT_LEVELS = {
  0: { name: 'Warning', priority: 'HIGH', action: 'created', forwardFlag: () => FORWARD_WARNINGS },
  1: { name: 'Critical', priority: 'CRITICAL', action: 'created', forwardFlag: () => FORWARD_CRITICAL },
  2: { name: 'System Internal', priority: null, action: null, forwardFlag: () => false }, // always skip
  3: { name: 'Improved', priority: 'LOW', action: 'resolved', forwardFlag: () => FORWARD_IMPROVED },
};

// ---------------------------------------------------------------------------
// Basic Auth Validation
// ---------------------------------------------------------------------------

/**
 * Validate Basic Auth credentials from the incoming request.
 * Catchpoint sends: Authorization: Basic {Base64(username:password)}
 *
 * Returns true if valid, false otherwise.
 * If BASIC_AUTH_USERNAME is not configured, auth is skipped (allows direct invocation).
 */
function validateBasicAuth(event) {
  if (!BASIC_AUTH_USERNAME) return true;

  const authHeader = event.headers?.authorization || event.headers?.Authorization;
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return false;
  }

  try {
    const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
    const colonIndex = decoded.indexOf(':');
    if (colonIndex === -1) return false;

    const username = decoded.slice(0, colonIndex);
    const password = decoded.slice(colonIndex + 1);

    const usernameMatch =
      username.length === BASIC_AUTH_USERNAME.length &&
      crypto.timingSafeEqual(Buffer.from(username), Buffer.from(BASIC_AUTH_USERNAME));
    const passwordMatch =
      password.length === BASIC_AUTH_PASSWORD.length &&
      crypto.timingSafeEqual(Buffer.from(password), Buffer.from(BASIC_AUTH_PASSWORD));

    return usernameMatch && passwordMatch;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Input Validation
// ---------------------------------------------------------------------------

/**
 * Validate the incoming Catchpoint alert payload.
 * Returns { valid: true, alert: object } or { valid: false, reason: string }.
 */
function validateAndParsePayload(event) {
  let rawBody;

  if (typeof event.body === 'string') {
    rawBody = event.body;
  } else if (event.body && typeof event.body === 'object') {
    return { valid: true, alert: event.body };
  } else if (event.Source || event.testId) {
    return { valid: true, alert: event };
  } else {
    return { valid: false, reason: 'Missing request body' };
  }

  if (Buffer.byteLength(rawBody, 'utf8') > MAX_PAYLOAD_SIZE) {
    return { valid: false, reason: 'Payload too large' };
  }

  try {
    const alert = JSON.parse(rawBody);
    if (typeof alert !== 'object' || alert === null || Array.isArray(alert)) {
      return { valid: false, reason: 'Payload must be a JSON object' };
    }
    return { valid: true, alert };
  } catch {
    return { valid: false, reason: 'Invalid JSON' };
  }
}

// ---------------------------------------------------------------------------
// Alert Filtering & Mapping
// ---------------------------------------------------------------------------

/**
 * Determine if an alert should be forwarded and get its mapping.
 * Returns { forward: true, priority, action, levelName } or { forward: false, reason }.
 */
function evaluateAlert(notificationLevelId) {
  const level = parseInt(notificationLevelId, 10);
  const mapping = CATCHPOINT_LEVELS[level];

  if (!mapping) {
    // Unknown level — forward as HIGH/created by default
    return { forward: true, priority: 'HIGH', action: 'created', levelName: `Unknown (${level})` };
  }

  if (!mapping.forwardFlag()) {
    return { forward: false, reason: `${mapping.name} alerts are disabled (level ${level})` };
  }

  if (!mapping.priority) {
    return { forward: false, reason: `${mapping.name} alerts are always skipped (level ${level})` };
  }

  return { forward: true, priority: mapping.priority, action: mapping.action, levelName: mapping.name };
}

// ---------------------------------------------------------------------------
// Payload Transformation
// ---------------------------------------------------------------------------

/**
 * Transform a Catchpoint alert payload into the DevOps Agent webhook format.
 *
 * DevOps Agent schema:
 * {
 *   eventType: 'incident',
 *   incidentId: string,
 *   action: 'created' | 'updated' | 'closed' | 'resolved',
 *   priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'MINIMAL',
 *   title: string,
 *   description?: string,
 *   timestamp?: string,
 *   service?: string,
 *   data?: object
 * }
 */
function transformCatchpointToDevOpsAgent(catchpointAlert, priority, action) {
  const alertType = catchpointAlert.alertType || 'Unknown';
  const testName = catchpointAlert.testName || 'Unknown Test';
  const monitorType = catchpointAlert.monitorType || 'Unknown';
  const testId = catchpointAlert.testId || 'unknown';
  const nodeName = catchpointAlert.nodeName || 'unknown';

  const timestamp = catchpointAlert.time_of_event
    ? new Date(catchpointAlert.time_of_event).toISOString()
    : new Date().toISOString();

  // Use testId as stable incident ID so "Improved" alerts can resolve the original incident
  const incidentId = `catchpoint-${testId}`;

  // Differentiate title and description based on action
  let title;
  let description;

  if (action === 'resolved') {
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
  } else if (action === 'closed') {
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

  return {
    eventType: 'incident',
    incidentId,
    action,
    priority,
    title,
    description,
    timestamp,
    service: catchpointAlert.productName || 'CatchPoint',
    data: {
      metadata: {
        ...catchpointAlert,
        _source: 'catchpoint',
      },
    },
  };
}

// ---------------------------------------------------------------------------
// HMAC Signing
// ---------------------------------------------------------------------------

/**
 * Sign the payload using HMAC-SHA256 (Version 1 authentication).
 */
function signPayload(payload, secret) {
  const timestamp = new Date().toISOString();
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${timestamp}:${payload}`, 'utf8');
  const signature = hmac.digest('base64');
  return { signature, timestamp };
}

// ---------------------------------------------------------------------------
// Forward to DevOps Agent
// ---------------------------------------------------------------------------

async function forwardToDevOpsAgent(transformedPayload) {
  const payload = JSON.stringify(transformedPayload);
  const { signature, timestamp } = signPayload(payload, DEVOPS_AGENT_WEBHOOK_SECRET);

  const response = await fetch(DEVOPS_AGENT_WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-amzn-event-timestamp': timestamp,
      'x-amzn-event-signature': signature,
    },
    body: payload,
  });

  const responseText = await response.text();
  return { statusCode: response.status, body: responseText };
}

// ---------------------------------------------------------------------------
// Lambda Handler
// ---------------------------------------------------------------------------

export const handler = async (event) => {
  // --- 1. Validate Basic Auth ---
  if (!validateBasicAuth(event)) {
    console.warn('Unauthorized request received');
    return {
      statusCode: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="Catchpoint Webhook"' },
      body: JSON.stringify({ error: 'Unauthorized' }),
    };
  }

  // --- 2. Validate Lambda configuration ---
  if (!DEVOPS_AGENT_WEBHOOK_URL || !DEVOPS_AGENT_WEBHOOK_SECRET) {
    console.error('Missing required environment variables');
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }

  // --- 3. Validate and parse incoming payload ---
  const { valid, alert: catchpointAlert, reason } = validateAndParsePayload(event);
  if (!valid) {
    console.warn(`Invalid payload: ${reason}`);
    return {
      statusCode: 400,
      body: JSON.stringify({ error: 'Bad request' }),
    };
  }

  // Log only non-sensitive metadata
  console.log('Processing alert:', JSON.stringify({
    source: catchpointAlert.Source,
    alertType: catchpointAlert.alertType,
    testId: catchpointAlert.testId,
    testName: catchpointAlert.testName,
    severity: catchpointAlert.severity,
    monitorType: catchpointAlert.monitorType,
    nodeName: catchpointAlert.nodeName,
  }));

  // --- 4. Evaluate alert level and filtering ---
  const evaluation = evaluateAlert(catchpointAlert.severity);
  if (!evaluation.forward) {
    console.log(`Alert skipped: ${evaluation.reason}`);
    return {
      statusCode: 200,
      body: JSON.stringify({ message: 'Alert skipped by filter', reason: evaluation.reason }),
    };
  }

  console.log(`Alert accepted: level=${evaluation.levelName}, priority=${evaluation.priority}, action=${evaluation.action}`);

  try {
    // --- 5. Transform Catchpoint alert → DevOps Agent format ---
    const transformedPayload = transformCatchpointToDevOpsAgent(
      catchpointAlert,
      evaluation.priority,
      evaluation.action,
    );

    // --- 6. Forward to DevOps Agent ---
    const result = await forwardToDevOpsAgent(transformedPayload);

    console.log(`DevOps Agent response status: ${result.statusCode}`);

    if (result.statusCode >= 200 && result.statusCode < 300) {
      return {
        statusCode: 200,
        body: JSON.stringify({ message: 'Alert forwarded successfully' }),
      };
    } else {
      console.error(`DevOps Agent returned error status: ${result.statusCode}`);
      return {
        statusCode: 502,
        body: JSON.stringify({ error: 'Failed to forward alert' }),
      };
    }
  } catch (error) {
    console.error('Error processing alert:', error.message);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
};
