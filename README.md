# Catchpoint → AWS DevOps Agent Custom Webhook Integration

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)

A serverless pipeline that receives [Catchpoint](https://www.catchpoint.com/) alert webhooks, transforms them, and forwards them to [AWS DevOps Agent](https://docs.aws.amazon.com/devopsagent/latest/userguide/configuring-capabilities-for-aws-devops-agent-invoking-devops-agent-through-webhook.html) custom webhook to automatically create investigations.

> **Note:** This solution reuses the [Catchpoint Alert Data Webhook format originally designed for ServiceNow](https://www.servicenow.com/docs/r/it-operations-management/event-management/catchpoint-event-collection.html) (Step 1 of the procedure), but redirects it to an AWS Lambda endpoint that transforms and forwards the alert to DevOps Agent.

## Architecture

```
        ┌──────────────────────┐
        │   Catchpoint         │
        │   Alert Webhook      │
        └──────────┬───────────┘
                   │ POST (Basic Auth)
                   ▼
        ┌──────────────────────┐
        │   API Gateway        │
        │   HTTP API           │
        │   /webhook/catchpoint│
        └──────────┬───────────┘
                   │
                   ▼
        ┌──────────────────────┐
        │   Lambda             │
        │   Transform &        │
        │   HMAC Sign &        │
        │   Forward            │
        └──────────┬───────────┘
                   │ HMAC v1
                   ▼
        ┌──────────────────────┐
        │   DevOps Agent       │
        │   Custom Webhook     │
        │   Creates / Resolves │
        │   Investigation      │
        └──────────────────────┘
```

## How It Works

1. **Catchpoint** sends an alert webhook (HTTP POST) to the API Gateway endpoint
2. **Lambda** validates the request using Basic Auth
3. **Lambda** checks the alert severity against the configured minimum threshold (severity filtering)
4. **Lambda** transforms the Catchpoint alert into the [DevOps Agent webhook format](https://docs.aws.amazon.com/devopsagent/latest/userguide/configuring-capabilities-for-aws-devops-agent-invoking-devops-agent-through-webhook.html)
5. **Lambda** signs the request using HMAC-SHA256 (Version 1) and forwards it to DevOps Agent
6. **DevOps Agent** creates a new investigation based on the alert

### Alert Filtering

Not all Catchpoint alerts need to create DevOps Agent investigations. Three boolean parameters control which [notification levels](https://docs.catchpoint.com/api-v2/#tag/Alerts) are forwarded:

| Parameter | Catchpoint Level | ID | DevOps Agent Priority | DevOps Agent Action | Default |
|---|---|---|---|---|---|
| `ForwardWarnings` | Warning | 0 | HIGH | `created` | `true` |
| `ForwardCritical` | Critical | 1 | CRITICAL | `created` | `true` |
| — | System Internal | 2 | — | *(always skipped)* | — |
| `ForwardImproved` | Improved | 3 | LOW | `resolved` | `true` |

**Examples:**
- To forward only Critical alerts: set `ForwardWarnings=false`, `ForwardImproved=false`
- To track resolution: keep `ForwardImproved=true` — DevOps Agent receives `action: "resolved"` when the alert improves

Filtered alerts are acknowledged with `200 OK` but not forwarded to DevOps Agent.

> **Note:** Catchpoint alerts are pushed from the Las Vegas datacenter: `64.147.163.0/24`. Catchpoint only supports standard HTTP ports (443, 80, 8080). API Gateway uses port 443, so this is compatible.

### Payload Transformation

The Lambda maps Catchpoint alerts to the DevOps Agent schema:

| Catchpoint Field | DevOps Agent Field | Notes |
|---|---|---|
| — | `eventType` | Always `"incident"` |
| `testId` | `incidentId` | Stable ID (`catchpoint-{testId}`) for lifecycle correlation |
| `severity` (notificationLevelId) | `action` | 0,1 → `"created"`, 3 → `"resolved"` |
| `severity` (notificationLevelId) | `priority` | 0 → HIGH, 1 → CRITICAL, 3 → LOW |
| `alertType` + `testName` + `monitorType` | `title` | Formatted title |
| `addtionalInformation` + context | `description` | Full alert details |
| `time_of_event` | `timestamp` | ISO 8601 format |
| `productName` | `service` | Falls back to "CatchPoint" |
| *(entire alert)* | `data` | Original Catchpoint payload attached |

### HMAC Signing (Version 1)

The Lambda signs outbound requests to DevOps Agent using:

```
HMAC-SHA256(secret, "${timestamp}:${payload}") → base64
```

Headers sent:
- `Content-Type: application/json`
- `x-amzn-event-timestamp: <ISO 8601 timestamp>`
- `x-amzn-event-signature: <HMAC-SHA256 base64 signature>`

## Project Structure

```
├── lambda/
│   ├── index.mjs                       # Lambda handler
│   └── package.json
├── mock/
│   ├── send-catchpoint-alert.mjs       # Mock: send Critical alert to API Gateway (creates investigation)
│   ├── send-catchpoint-improved-alert.mjs # Mock: send Improved alert (resolves investigation)
│   └── send-direct-to-devops-agent.mjs # Mock: send directly to DevOps Agent (webhook test)
├── docs/
│   └── catchpoint-webhook-template.txt # Catchpoint webhook template (copy-paste ready)
├── template.yaml                       # AWS SAM template
├── samconfig.toml.example              # SAM deployment config template
├── .env.example                        # Environment variable template
├── package.json
├── LICENSE
└── README.md
```

## Prerequisites

- [Node.js](https://nodejs.org/) 20+
- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
- [AWS CLI](https://aws.amazon.com/cli/) configured with appropriate credentials
- An [AWS DevOps Agent](https://docs.aws.amazon.com/devopsagent/latest/userguide/configuring-capabilities-for-aws-devops-agent-invoking-devops-agent-through-webhook.html) custom webhook (URL + HMAC secret)

## Setup Guide

This guide walks you through the complete end-to-end setup, from creating the DevOps Agent webhook to configuring Catchpoint alerts.

### Step 1: Create a DevOps Agent Custom Webhook

Before deploying this solution, you need a custom webhook in AWS DevOps Agent.

1. Open the [AWS DevOps Agent console](https://console.aws.amazon.com/devopsagent/)
2. Navigate to your Agent Space
3. Go to **Settings > Webhooks > Custom Webhooks**
4. Click **Create webhook**
5. Select **Version 1 (HMAC authentication)**
6. Copy the **Webhook URL** and **Secret key** — you'll need these in the next step

> For detailed instructions, see [Invoking DevOps Agent through webhook](https://docs.aws.amazon.com/devopsagent/latest/userguide/configuring-capabilities-for-aws-devops-agent-invoking-devops-agent-through-webhook.html).

### Step 2: Clone and Configure

```bash
git clone https://github.com/stefansaftic/aws-devops-agent-catchpoint-integration.git
cd aws-devops-agent-catchpoint-integration

# Copy config templates
cp .env.example .env
cp samconfig.toml.example samconfig.toml
```

Edit `.env` with your values:

| Variable | Description |
|---|---|
| `DEVOPS_AGENT_WEBHOOK_URL` | Webhook URL from Step 1 |
| `DEVOPS_AGENT_WEBHOOK_SECRET` | HMAC secret key from Step 1 |
| `BASIC_AUTH_USERNAME` | Username for Catchpoint Basic Auth (e.g., `catchpoint`) |
| `BASIC_AUTH_PASSWORD` | Password for Catchpoint Basic Auth (choose a strong password) |
| `API_GATEWAY_URL` | Set after deployment in Step 4 |

### Step 3: Test DevOps Agent Webhook (Optional)

Before deploying, verify your DevOps Agent webhook is working:

```bash
npm run mock:direct
```

This sends a mock Catchpoint alert directly to the DevOps Agent webhook (bypasses AWS infrastructure). You should see a `200` response and a new investigation in the DevOps Agent console.

### Step 4: Deploy to AWS

```bash
# First time — interactive prompts for parameters
npm run deploy:guided

# Subsequent deployments
npm run deploy
```

During the guided deploy, SAM will prompt you for each parameter. Enter the values from Steps 1-2.

SAM automatically handles:
- ✅ Building the Lambda function
- ✅ Creating an S3 bucket for deployment artifacts
- ✅ Packaging and uploading the Lambda code
- ✅ Creating the API Gateway HTTP API
- ✅ Creating the Lambda function with IAM role
- ✅ Wiring up API Gateway → Lambda integration & permissions

After deployment, copy the `ApiGatewayUrl` from the stack outputs into your `.env` file:

```bash
aws cloudformation describe-stacks \
  --stack-name catchpoint-devops-agent-webhook \
  --query 'Stacks[0].Outputs[?OutputKey==`ApiGatewayUrl`].OutputValue' \
  --output text
```

### Step 5: Test End-to-End

Test the full pipeline with mock alerts:

```bash
# Send a Critical alert → creates an investigation in DevOps Agent
npm run mock:send

# Send an Improved alert → resolves the investigation
npm run mock:resolve
```

Verify in the DevOps Agent console that an investigation was created and then resolved.

### Step 6: Configure Catchpoint

Now connect Catchpoint to send real alerts to your API Gateway endpoint.

> This follows the same pattern as the [Catchpoint ServiceNow Integration Guide](https://docs.catchpoint.com/docs/servicenow-integration-guide), but with your API Gateway URL instead of the ServiceNow URL.

1. Log in to the **Catchpoint Portal**
2. Go to **Settings > API > Alert Webhook**
3. Select **Enable**
4. Click **Add URL**
5. Enter a **Name** (e.g., `DevOps Agent Webhook`)
6. Input the **URL** — your API Gateway URL from Step 4:
   ```
   https://<api-id>.execute-api.<region>.amazonaws.com/webhook/catchpoint
   ```
7. Select **Template** under **Format**
8. Click **Add New** to create a new template:
   - Enter a template **Name** (e.g., `DevOps Agent Template`)
   - Paste the template from [`docs/catchpoint-webhook-template.txt`](docs/catchpoint-webhook-template.txt)
   - Click **Save**
9. Select the newly created template
10. Add an email address to **On Failure Alert**
11. Check **Apply to All Alerts** (or assign to specific tests — see below)
12. Expand **Requests** and click **Add API Request Headers**
13. Add the following headers:

| Header | Value |
|---|---|
| `Authorization` | `Basic <Base64 encoded username:password>` |
| `Content-Type` | `application/json` |

**To generate the Base64 encoded credentials:**

```bash
# Replace with your BASIC_AUTH_USERNAME and BASIC_AUTH_PASSWORD from Step 2
echo -n "catchpoint:yourpassword" | base64
# Output: Y2F0Y2hwb2ludDp5b3VycGFzc3dvcmQ=
```

Then use: `Basic Y2F0Y2hwb2ludDp5b3VycGFzc3dvcmQ=`

14. Click **Save**

#### Assigning to Specific Tests (Optional)

If you have multiple Alert Webhook endpoints configured, you can assign this webhook to specific alerts at the **Product**, **Folder**, **Test**, or **RUM** level:

1. Go to the test's **Alert** settings
2. Click the **API Endpoints** dropdown
3. Select the DevOps Agent webhook endpoint

> **Note:** By default, Catchpoint allows only 3 alert webhook endpoints per division/client. Contact your Catchpoint CSM to increase this limit if needed.

> **Reference:** For a full list of available template macros, see the [Alert Webhook Macro Index](https://docs.catchpoint.com/docs/Alert-Webhook-Macro-Index).

## Available Scripts

| Script | Description |
|---|---|
| `npm run build` | Build the SAM application |
| `npm run deploy` | Build and deploy to AWS |
| `npm run deploy:guided` | Build and deploy with interactive prompts (first time) |
| `npm run delete` | Delete the CloudFormation stack and all resources |
| `npm run mock:send` | Send mock Critical alert to API Gateway (creates investigation) |
| `npm run mock:resolve` | Send mock Improved alert to API Gateway (resolves investigation) |
| `npm run mock:direct` | Send mock alert directly to DevOps Agent (webhook test) |

## Troubleshooting

### Check Lambda Logs

```bash
aws logs tail /aws/lambda/catchpoint-devops-agent-webhook-catchpoint-handler --follow
```

### Test Lambda Locally

```bash
sam local start-api
# Then send requests to http://localhost:3000/webhook/catchpoint
```

### Common Issues

| Issue | Solution |
|---|---|
| `401 Unauthorized` | Check Basic Auth credentials match between Catchpoint and Lambda config |
| `500 Internal Server Error` | Check Lambda logs — likely missing `DEVOPS_AGENT_WEBHOOK_URL` or `DEVOPS_AGENT_WEBHOOK_SECRET` |
| DevOps Agent returns error | Verify webhook URL and HMAC secret are correct |
| Mock script fails | Ensure `.env` file exists with correct values |

## Cleanup

```bash
npm run delete
```

## Cost Estimation

This solution uses serverless AWS services with pay-per-use pricing. The cost per alert is minimal.

### Per-Alert Cost Breakdown (us-east-1)

| Component | Cost per Alert | Calculation |
|---|---|---|
| API Gateway (HTTP API) | $0.0000010 | $1.00 / 1M requests |
| Lambda (compute) | $0.0000002 | 128 MB × 500ms × $0.0000166667/GB-s |
| Lambda (request) | $0.0000002 | $0.20 / 1M requests |
| CloudWatch Logs | $0.0000003 | ~0.5 KB × $0.50/GB |
| **Total per alert** | **≈ $0.0000017** | |

### Monthly Cost at 1 Million Alerts

| Component | Monthly Cost |
|---|---|
| API Gateway | $1.00 |
| Lambda (compute + requests) | $0.40 |
| CloudWatch Logs | $0.25 |
| S3 (deployment artifacts) | ~$0.01 |
| **Total** | **≈ $1.66/month** |

> **Note:** AWS DevOps Agent is currently in Preview and pricing has not been announced. The costs above cover only the webhook pipeline infrastructure (API Gateway + Lambda). DevOps Agent costs are not included.

> **Tip:** Use [alert filtering](#alert-filtering) to reduce the number of alerts forwarded to DevOps Agent, further lowering costs.

## Security Considerations

This solution follows security best practices for a webhook integration:

### Built-in Security

- **Basic Auth validation** — Incoming requests from Catchpoint are validated using Basic Auth credentials with [timing-safe comparison](https://nodejs.org/api/crypto.html#cryptotimingsafeequala-b) to prevent timing attacks
- **HMAC-SHA256 signing** — Outbound requests to DevOps Agent are signed using HMAC-SHA256 (Version 1), ensuring request integrity and authenticity
- **Input validation** — Payload size limits (256 KB), JSON format validation, and type checking
- **Minimal logging** — Only non-sensitive metadata (test ID, alert type, severity) is logged to CloudWatch. Auth headers, payloads, and secrets are never logged
- **Generic error responses** — Internal error details are never exposed to callers
- **Least-privilege IAM** — Lambda uses only `AWSLambdaBasicExecutionRole` (CloudWatch Logs access only)
- **NoEcho parameters** — Sensitive CloudFormation parameters are masked in the AWS Console

### Production Recommendations

For production deployments, consider these additional hardening steps:

| Recommendation | Description |
|---|---|
| **AWS Secrets Manager** | Store `DEVOPS_AGENT_WEBHOOK_SECRET` and Basic Auth credentials in [AWS Secrets Manager](https://aws.amazon.com/secrets-manager/) instead of Lambda environment variables for automatic rotation and audit logging |
| **API Gateway throttling** | Configure [request throttling](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-throttling.html) on the HTTP API to protect against abuse |
| **AWS WAF** | Add [AWS WAF](https://aws.amazon.com/waf/) to the API Gateway for IP allowlisting (Catchpoint pushes from `64.147.163.0/24`), rate limiting, and geo-blocking |
| **VPC configuration** | Deploy the Lambda in a VPC with a NAT Gateway if your security policy requires it |
| **CloudWatch alarms** | Set up alarms for 401/500 error rates to detect unauthorized access attempts |

## References

- [AWS DevOps Agent — Invoking through Webhook](https://docs.aws.amazon.com/devopsagent/latest/userguide/configuring-capabilities-for-aws-devops-agent-invoking-devops-agent-through-webhook.html)
- [Catchpoint ServiceNow Integration Guide](https://docs.catchpoint.com/docs/servicenow-integration-guide) — Our Catchpoint configuration follows this same pattern
- [Catchpoint Alert Webhook Macro Index](https://docs.catchpoint.com/docs/Alert-Webhook-Macro-Index) — Full list of template macros
- [Catchpoint Event Collection (ServiceNow docs)](https://www.servicenow.com/docs/r/it-operations-management/event-management/catchpoint-event-collection.html)
- [AWS SAM CLI Documentation](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/)

## License

This project is licensed under the Apache License 2.0 — see the [LICENSE](LICENSE) file for details.
