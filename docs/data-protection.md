# Tower data protection documentation

This document describes the data protection-relevant technical architecture of Tower.
Tower is open source and can be deployed by different controllers.
Deployment-specific details such as the controller, administrators, exact AWS account, exact Azure Communication Services resource, authentication server, Brevo account, Google API key, and operational retention policies must be completed for each deployment.

Unless a deployment overrides it, the backend defaults to AWS region `eu-central-1`.
That places Lambda, DynamoDB, S3, SES, and the regional API Gateway service in Frankfurt, Germany.
The SAM template does not currently configure API Gateway as `REGIONAL`,
so the generated REST API uses API Gateway's default edge-optimized endpoint unless a deployment changes it.
With the edge-optimized default,
requests and headers pass through AWS-managed CloudFront edge locations before reaching the regional API Gateway service.
Azure Communication Services is configured by endpoint and access key and therefore uses the geography of the configured ACS resource.
If ACS diagnostic logging is enabled, Azure's default retention is 30 days unless the deployment changes it.

## System components

| Component | Role | Location / region | Personal data handled |
| --- | --- | --- | --- |
| Tower mobile apps (iOS and Android) | Caller apps for end users. | User device. | Local user UUID, locally stored first name and e-mail, additional local profile data, microphone/camera/video, photos when requested, location when requested, ACS token. |
| `tower-staff` web app | Assistant app. | Deployment-specific. With an absolute backend URL it can be static-asset hosting only; with the default relative API endpoint, the hosting server must reverse-proxy backend API calls and is in the protected assistant API data path. | Assistant credentials in browser authentication flow, ACS token, waiting-call metadata, in-call audio/video, caller profile shown in the session, location, requested photos. |
| API Gateway | Public backend API and Basic-auth protected assistant API. The default SAM REST API endpoint is edge-optimized unless a deployment configures a regional endpoint. | Regional service in the configured AWS region, default `eu-central-1`; edge-optimized requests pass through AWS-managed CloudFront edge locations. | Request bodies, authorization headers for assistant endpoints, caller UUIDs, assistant usernames. |
| Lambda | Tower backend handlers. | Same AWS region as the stack, default `eu-central-1`. | Caller UUIDs, ACS user IDs/tokens, assistance queue records, call records, S3 signed URL keys, username rows. |
| DynamoDB `AssistanceRequests` | Queue of callers waiting for assistance. | Same AWS region as the stack, default `eu-central-1`. | Caller username derived from UUID and request timestamp. |
| DynamoDB `CallRecords` | Operational call log. | Same AWS region as the stack, default `eu-central-1`. | Caller username, assistant username, meeting UUID, start/accept/end timestamps, billable flag. |
| DynamoDB `Vouchers` | Voucher issuance and one-time redemption. | Same AWS region as the stack, default `eu-central-1`. | Voucher code, display name, minutes, creation timestamp, validity duration, expiry, and redeeming caller username. |
| DynamoDB `CommunicationUserIds` | Mapping from Tower usernames to ACS identities. | Same AWS region as the stack, default `eu-central-1`. | Caller or assistant username and ACS communication user ID. |
| DynamoDB `UserProfiles` | Backend user/profile table. | Same AWS region as the stack, default `eu-central-1`. | Username rows for created caller/assistant identities. The backend code still defines richer profile fields, but the current apps do not use them. |
| S3 runtime upload bucket | Temporary photo exchange between caller app and staff app. | Same AWS region as the stack, default `eu-central-1`. | JPEG photos requested by assistants during calls. |
| SES | E-mail sender configured for unused backend profile e-mail code paths. | Same AWS region as the stack, default `eu-central-1`. | Recipient e-mail address and confirmation e-mail metadata if those unused code paths are called directly. |
| Azure Communication Services | Real-time calls, data channels, identities, and call tokens. | Configured Azure ACS resource geography. | Audio/video, data-channel messages, ACS user IDs, access tokens, call diagnostics if enabled. |
| Assistant authentication server | Verifies assistant Basic Auth credentials for protected backend endpoints. | Deployment-specific. | Assistant usernames and authentication secrets. |
| Google Maps | Shows caller location to assistants in `tower-staff`. | Google service; storage/processing location is determined by the Google Maps configuration and terms. | Location coordinates sent by the caller app and displayed as Static Maps / Maps links in the staff app. |
| Brevo / sibforms | Newsletter/contact handoff from caller apps. | Brevo account configuration; separate from Tower backend. | First name, last name, and e-mail submitted by the apps when the user chooses the newsletter/contact flow. |
| Appointment booking website/tool | Appointment booking opened by caller apps when the service is closed. | `tower-assist.de` website and booking provider are deployment-specific. | Locally stored first name and e-mail sent as URL query parameters. |

## Data flow diagram

```mermaid
flowchart LR
    mobile[Tower mobile app\niOS or Android user device]
    staff[tower-staff\nAssistant browser]
    auth[Assistant auth server\nDeployment-specific]
    staffproxy[Optional staff hosting reverse proxy\nwhen API endpoint is relative\nDeployment-specific]
    edge[API Gateway edge-optimized endpoint\nAWS-managed CloudFront edge locations\ndefault unless REGIONAL is configured]
    api[API Gateway regional service\nAWS eu-central-1 by default]
    lambda[Lambda handlers\nAWS eu-central-1 by default]
    queue[(DynamoDB AssistanceRequests\nAWS eu-central-1 by default)]
    calls[(DynamoDB CallRecords\nAWS eu-central-1 by default)]
    vouchers[(DynamoDB Vouchers\nAWS eu-central-1 by default)]
    acsids[(DynamoDB CommunicationUserIds\nAWS eu-central-1 by default)]
    profiles[(DynamoDB UserProfiles\nusername rows\nAWS eu-central-1 by default)]
    s3[(S3 runtime upload bucket\nAWS eu-central-1 by default)]
    ses[SES\noptional\nAWS eu-central-1 by default]
    acs[Azure Communication Services\nConfigured ACS geography]
    maps[Google Maps]
    brevo[Brevo / sibforms]
    booking[Appointment booking website/tool]

    mobile -->|register/request/await/cancel with UUID| edge
    staff -->|absolute backend URL: Basic Auth protected assistant API| edge
    staff -->|default relative /api endpoint: Basic Auth and assistant API traffic| staffproxy
    staffproxy -->|proxied backend requests| edge
    edge -->|unless deployment configures REGIONAL endpoint| api
    api --> lambda
    lambda -->|HEAD Basic Auth check| auth
    lambda -->|queue caller username + timestamp| queue
    lambda -->|call log: caller, assistant, timestamps, billable| calls
    lambda -->|voucher terms, code, caller username and expiry| vouchers
    lambda -->|Tower username <-> ACS user ID| acsids
    lambda -->|username rows| profiles
    lambda -->|unused profile e-mail path| ses
    lambda -->|create ACS identities and tokens| acs
    mobile <-->|audio/video/data channel| acs
    staff <-->|audio/video/data channel| acs
    staff -->|capturePhotoRequest over ACS data channel| mobile
    mobile -->|PUT JPEG via signed upload URL| s3
    staff -->|GET JPEG via signed download URL| s3
    mobile -->|profile/contact/newsletter form data| brevo
    mobile -->|firstname/e-mail URL query parameters when booking| booking
    staff -->|static map and Maps search URL for received coordinates| maps
```

## Normal processing flows

### Caller registration and assistance queue

1. The iOS or Android app creates or receives a random UUID using `POST /registerUser`.
   The UUID is stored locally and is the app instance's lightweight identifier.
   There are no real caller accounts in the current architecture.
2. The backend maps the UUID to an internal username of the form `user_<uuid>`.
   It creates or reuses an Azure Communication Services user and stores the mapping in DynamoDB `CommunicationUserIds`.
   New users also get a DynamoDB `UserProfiles` row containing the username.
3. When the caller requests assistance, the app sends the UUID to `POST /requestAssistance`.
   Lambda issues an ACS token with `voip.join` scope and writes an `AssistanceRequests` queue item.
4. The caller app keeps the queue item alive through `POST /awaitAssistance`.
   The queue item TTL is refreshed while the caller is waiting.
5. If the caller cancels before being connected, the app calls `POST /cancelAssistance`.
   The backend deletes the queue item and writes a non-billable call record for the abandoned request.

### Assistant authentication and call handling

`tower-staff` is built with `REACT_APP_TOWER_API_ENDPOINT`.
If this value is an absolute backend URL,
the staff web server only serves static assets and the browser calls API Gateway directly.
If this value is a relative path such as the default `/api`,
the staff hosting server must reverse-proxy those requests to the backend.
In that deployment shape,
the hosting/proxy component can process assistant Basic Auth headers,
browser credentials,
protected assistant endpoint traffic,
waiting-call metadata,
photo URL requests,
and backend responses.
Its provider,
location,
request-log retention,
and administrative access controls must be covered in the deployment-specific data protection documentation.

1. Each assistant has a personal account in a deployment-specific authentication server.
   Assistant accounts are created and deleted manually by administrators.
2. Protected assistant endpoints use API Gateway's Lambda authorizer.
   The authorizer forwards the Basic Auth header to the configured `AUTH_URL` using a `HEAD` request.
   Authorization is cached by API Gateway for five minutes.
3. `tower-staff` calls `GET /assistanceToken` to receive an ACS token with `voip` scope and a 12-hour lifetime.
4. `tower-staff` polls `GET /offerAssistance` for pending assistance requests.
5. `tower-staff` calls `POST /beginAssistance` to pop the oldest request from the queue.
   The backend writes a `CallRecords` item containing caller username, assistant username, start timestamp, accept timestamp, meeting UUID, and `Billable=true`.
   The response includes the caller's `UserProfiles` username row and ACS identity object.
6. The backend exposes `POST /endAssistance` so an authenticated assistant can close an open call record with the meeting UUID and optional `nonBillable` flag.
   If this endpoint is called,
   the backend records the end timestamp and billable flag.
   The current `tower-staff` app does not call this endpoint in its normal answered-call flow,
   so answered call records usually do not receive an end timestamp unless another integration calls it.

### Vouchers

Authenticated assistants can create vouchers with a display name, minute amount, and validity duration.
`POST /createVouchers` stores these terms and the creation timestamp,
and returns the generated codes and a redemption deadline 4 years after creation.
`POST /redeemVoucher` accepts a code and caller UUID without assistant authentication.
It stores the derived caller username and a validity end calculated from redemption time,
and resets the record's TTL to that validity end.
The conditional update allows only one redemption.
Caller identity follows the existing UUID-based model, not authenticated account ownership.
Treat voucher codes as bearer-like values and avoid recording them in request or response logs.

### Real-time call content

Audio, video, and data-channel messages flow through Azure Communication Services.
The Tower backend does not receive or store audio, video, or data-channel content.
If ACS diagnostic logging is enabled for a deployment, Azure may store diagnostic records for the configured retention period;
by default, this is 30 days.

The caller apps send data-channel messages during the call, including:

- `userHelloEvent` with client identifier/version and local user profile.
- `orientationEvent` for video orientation.
- `locationResponse` and `locationEvent` after the assistant requests location and the app/user allows location access.
- `capturePhotoResponse` after a requested photo was captured and uploaded.
- `switchCameraResponse` and `toggleTorchResponse` after requested camera-control actions.
- Error variants of response/event messages, including `capturePhotoResponse`, `locationResponse`, `locationEvent`, and `errorEvent`.
- `photoDataEvent` only for legacy in-channel photo transfer.

The staff app sends these data-channel messages during the call:

- `capturePhotoRequest` to request a photo.
- `locationRequest` to request location updates.
- `switchCameraRequest`, `toggleTorchRequest`, `holdEvent`, `resumeEvent`, and `videoToggleEvent` for call control.

The current staff web app writes received and sent data-channel messages to the browser console.
Depending on the browser and developer-tools state,
this can expose profile data, location coordinates, errors, and legacy in-channel photo data on the assistant device during or after the session.
Tower does not send those browser-console logs back to the backend.

There is no technical in-app permission workflow for assistant requests such as taking a photo during a call.
Permission is requested verbally in the call by the assistant.
Platform permission prompts still apply for camera, microphone, and location access.

### Photos

Photos are requested by assistants through the ACS data channel.
The backend creates a pre-signed S3 upload URL for the caller app.
The upload URL expires after 5 minutes.
The caller app uploads a JPEG directly to S3 and reports the generated object key back to `tower-staff`.
The staff app requests a pre-signed S3 download URL from the backend.
The download URL expires after 120 minutes.
The S3 bucket has a lifecycle rule that expires uploaded objects after 1 day; actual deletion can happen asynchronously after lifecycle expiry.

The technical authorization boundary for photo URL creation is the assistant's Basic Auth login only.
The backend does not bind upload or download URL requests to a specific call,
caller,
meeting,
or assistant.
Object keys are generated as non-guessable UUID-based paths,
and the backend does not provide a way for assistants to list bucket contents.
An authenticated assistant can create upload URLs and can create a download URL when they know an existing object key,
usually because the caller app sent that key back during the current call.

### Location and maps

Location is only transmitted after the assistant requests it during a call and the caller app has access to location services.
The caller app sends coordinates and optional accuracy/altitude/course values over the ACS data channel to `tower-staff`.
`tower-staff` renders a map with Google Static Maps and provides a Google Maps search link.
The backend does not store location coordinates.

### Local profile data

The iOS and Android caller apps store first name and e-mail locally.
They also store local profile values such as last name, gender, birthdate, and phone when the caller provides them.
This local profile is sent to the assistant in a `userHelloEvent` at the beginning of the call.
It is not retained by the Tower backend in the current normal architecture.

The backend contains a `UserProfiles` DynamoDB table.
Normal registration and assistance flows create rows containing the Tower username.

### Newsletter/contact handoff

The caller apps can submit first name, last name, and e-mail to Brevo/sibforms for contact or newsletter purposes.
This is a separate concern from the Tower backend.
Tower only feeds the data into Brevo;
retention and further processing are governed by the deployment's Brevo configuration and the relevant privacy notice.

### Appointment booking handoff

When Tower is closed, the caller apps can open `https://tower-assist.de/terminvereinbarung/` for appointment booking.
The apps store first name and e-mail locally and append them as `firstname` and `email` URL query parameters.
Those URL parameters are sent to the website/booking tool and may also be visible in browser history, hosting logs, proxies, analytics, and referrer handling depending on the deployment.

## Permissions concept (Berechtigungskonzept)

### Roles

| Role | Access | Notes |
| --- | --- | --- |
| Caller / app user | Can use public caller endpoints with the local UUID; can participate in ACS calls; can provide camera, microphone, location, photo, and profile data during a call. | No real caller accounts currently exist. The UUID is a moderately sensitive logging identifier because it links requests and call records. |
| Assistant / staff | Has a personal account in the authentication server; can access Basic-auth protected backend endpoints through `tower-staff`; can see waiting calls, accept calls, receive caller profile shown in-call, request photos/location, and see received photos/location during the session. Any authenticated assistant can also create photo upload URLs and create a download URL when they know an existing non-guessable object key. | Accounts are created and deleted manually by administrators. |
| Administrator | Has deployment-level access to AWS, Azure, hosting, logs, authentication server, and related configuration. | The concrete list of administrators and their exact access rights is deployment-specific and out of scope for this repository-level document. |

### Public caller endpoints

These endpoints do not require assistant authentication:

- `GET /` returns status, API version, opening hours, and configured voucher presets.
- `POST /redeemVoucher` assigns an unexpired, unredeemed voucher to the supplied caller UUID.
- `POST /registerUser` creates a UUID-backed Tower/ACS identity and a `UserProfiles` username row.
- `POST /requestAssistance` creates or refreshes the Tower/ACS identity, returns an ACS token, and queues the caller.
- `POST /awaitAssistance` keeps the assistance request alive.
- `POST /cancelAssistance` removes the assistance request and logs an abandoned call.
- `POST /getUser` and `POST /updateUser` are unused profile endpoints and are not part of the current normal app architecture.

Because caller UUIDs are bearer-like identifiers, apps and administrators should treat them as moderately sensitive.

### Assistant endpoints

These endpoints are protected by Basic Auth through the API Gateway Lambda authorizer:

- `POST /createVouchers` creates vouchers with assistant-supplied terms.
- `GET /assistanceToken` returns an ACS token for the authenticated assistant.
- `GET /offerAssistance` returns the oldest queued assistance request, if any.
- `POST /beginAssistance` accepts a queued request and creates a call record.
- `POST /endAssistance` closes an open call record for the authenticated assistant.
- `POST /createImageUploadUrl` creates a signed S3 upload URL for a caller photo.
- `POST /createImageDownloadUrl` creates a signed S3 download URL for an uploaded photo.

Photo URL endpoints are authorized only at the assistant-account level.
They do not check that the assistant is currently in a call,
that a caller requested or approved the action,
or that a requested object key belongs to that assistant or meeting.
The generated object keys are not guessable,
and the backend does not expose bucket listing to assistants.

The authorizer identifies the assistant by the Basic Auth username.
That username becomes the `Assistant` value in call records.

### Cloud and admin access

Administrators can access AWS, Azure, hosting, logs, and the authentication server for their deployment.
The repository cannot state which humans have those permissions.
MFA, break-glass access, and administrator assignment are deployment governance topics rather than application architecture.


## Deletion concept (Löschkonzept)

This section documents implemented technical deletion behavior.
Policy retention periods that are not implemented in code must be set by the deployment operator.

| Data category | Storage | Implemented deletion / retention |
| --- | --- | --- |
| Assistance queue item | DynamoDB `AssistanceRequests`. | TTL is refreshed while waiting and set to about 30 seconds after the last keepalive. The item is also deleted when an assistant begins the call or the caller cancels. DynamoDB TTL deletion is asynchronous after expiry. The table is deleted when the stack is deleted. |
| Abandoned call record | DynamoDB `CallRecords`. | No automatic deletion. The table has `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`, so records remain until manually deleted or a deployment adds a retention mechanism. |
| Answered call record | DynamoDB `CallRecords`. | No automatic deletion. Same retained table behavior as abandoned call records. The backend can store an end timestamp through `POST /endAssistance`, but the current `tower-staff` app does not call that endpoint in the normal flow. |
| Tower UUID / username records and related call logs | DynamoDB `CommunicationUserIds`, `UserProfiles`, and `CallRecords`. | No automatic deletion. All three tables are retained on stack deletion/replacement. If a caller wants the logging identifier removed, an administrator must delete matching rows from `CommunicationUserIds` and `UserProfiles` and delete or anonymize `CallRecords` rows where `Caller` equals `user_<uuid>`. |
| Voucher records | DynamoDB `Vouchers`. | TTL is initially 4 years days after creation and is reset to the end of validity on redemption. Actual TTL deletion is asynchronous. The table is retained on stack deletion/replacement. For caller erasure, delete matching records where `Username` equals `user_<uuid>`. |
| ACS communication identity | Azure Communication Services. | ACS tokens expire, but Tower does not implement automatic ACS identity deletion or token revocation. Deletion requests require a deployment/admin procedure in Azure in addition to DynamoDB cleanup. |
| Caller account | Not implemented. | There are currently no real caller accounts and therefore no automated account deletion flow. Account work is in flight and not part of this architecture yet. |
| Local caller profile data | UserDefaults on iOS; AndroidX DataStore on Android. | First name and e-mail are stored locally; additional profile values may also be stored. Retained until the user edits/removes values, resets app data, deletes the app, or device/cloud backup retention removes it. Android backup may preserve it according to device/account backup behavior. |
| Local caller UUID | UserDefaults on iOS; AndroidX DataStore on Android. | Retained until app data is reset/deleted or manually changed by app behavior. Android backup may preserve it according to device/account backup behavior. |
| Photos uploaded during calls | S3 runtime upload bucket. | Upload URL expires after 5 minutes; download URL expires after 120 minutes; bucket lifecycle expires objects after 1 day, with actual deletion happening asynchronously after lifecycle expiry. |
| Audio/video media | ACS real-time transport, caller app, and staff app. | Tower backend does not store media. ACS diagnostic logs are a separate operational log category when enabled. |
| Data-channel messages | ACS real-time transport, staff/caller app memory, and staff browser console. | Tower backend does not persist messages except when a photo is uploaded through S3. Staff app state is in browser memory during the call. The staff app also logs sent and received messages to the browser console; those console entries are local to the assistant device and are cleared when the assistant closes the browser or clears devtools. |
| Staff hosting/reverse-proxy logs | Staff hosting server, only when `REACT_APP_TOWER_API_ENDPOINT` is a relative path and backend requests are proxied through the hosting server. | Retention is deployment-specific. Operators should either disable personal-data request/response logging for the proxy path or define deletion/retention for logs that may contain Basic Auth headers, assistant usernames, caller UUIDs, waiting-call metadata, photo object keys, and backend responses. |
| Lambda logs | CloudWatch Logs. | No log retention is configured in the SAM template, so AWS keeps logs indefinitely by default unless the deployment configures retention. Logs can include caller UUIDs, assistant usernames, photo object keys, meeting UUIDs, and operational errors. |
| API Gateway access/execution logs | AWS API Gateway / CloudWatch if enabled. | Not configured in the SAM template. If enabled by the deployment, retention is deployment-specific. |
| Brevo newsletter/contact records | Brevo. | Managed outside the Tower backend. Retention/deletion must be configured in the Brevo account and privacy process. |
| Google Maps requests | Google Maps. | Managed by Google Maps terms and the deployment's Google configuration. Tower backend does not store map requests. |
| Appointment booking handoff data | Appointment website/tool, browser history, and possible proxy/hosting logs. | Managed outside the Tower backend. Retention/deletion must be configured in the website/booking provider and operational privacy process. |

## Technical input for VVT and privacy notice

This section is technical input only.
It is not a legal privacy notice.
The controller and data protection advisor must turn it into deployment-specific VVT/privacy text.

### Data categories and purposes

| Data category | Examples | Purpose | Source | Recipients / processors | Storage location |
| --- | --- | --- | --- | --- | --- |
| App instance identifier | UUID, `user_<uuid>`. | Recognize one caller app instance across requests and call logs; create ACS identity. | Caller app. | AWS (API Gateway, Lambda, DynamoDB); Azure Communication Services. | User device; DynamoDB in AWS region default `eu-central-1`; ACS identity in configured ACS geography. |
| Assistant identity | Basic Auth username, assistant ACS user ID. | Authenticate assistants, issue ACS tokens, attribute call records. | Assistant; authentication server. | AWS (API Gateway, Lambda, DynamoDB); Azure Communication Services; authentication server. | Deployment-specific authentication server; DynamoDB in AWS region default `eu-central-1`; ACS identity in configured ACS geography. |
| Authentication secret | Basic Auth password. | Verify assistant access. | Assistant. | Authentication server; AWS (API Gateway, Lambda); AWS-managed CloudFront edge locations when the API uses the default edge-optimized endpoint. | Deployment-specific authentication server only; Tower does not store the password. |
| Call queue metadata | Caller username, request timestamp, queue position. | Match callers with assistants. | Caller app; backend. | AWS (API Gateway, Lambda, DynamoDB); `tower-staff`. | DynamoDB in AWS region default `eu-central-1` until queue deletion/TTL expiry. |
| Voucher metadata | Code, display name, minutes, creation time, validity duration, validity end, redeeming caller username. | Issue and redeem minute entitlements once. | Assistant; caller app; backend. | AWS (API Gateway, Lambda, DynamoDB); assistant receiving issued codes; caller receiving redemption terms. | DynamoDB in AWS region default `eu-central-1` until TTL deletion. |
| Call log metadata | Caller username, assistant username, meeting UUID, start/accept/end timestamps, billable flag. | Operational records and billing/usage accounting. | Backend; `tower-staff`. | AWS (API Gateway, Lambda, DynamoDB); administrators. | DynamoDB in AWS region default `eu-central-1`; retained table unless manually deleted. |
| Audio and video | Microphone audio, live camera stream, assistant audio/video. | Real-time assistance call. | Caller app; `tower-staff`. | Azure Communication Services; caller app; `tower-staff`. | Not stored by Tower backend or by the real-time ACS transport documented here. |
| Data-channel control messages | Photo/location/camera/torch/hold/resume/video toggle events and errors. | Operate the assistance session. | Caller app; `tower-staff`. | Azure Communication Services; caller app; `tower-staff`. | Not stored by Tower backend or by the real-time ACS transport documented here. The staff browser console can hold local diagnostic entries until the assistant closes the browser or clears devtools. |
| Location | Latitude, longitude, optional altitude, accuracy, course. | Let assistant locate the caller when requested during a call. | Caller device location services. | Azure Communication Services; `tower-staff`; Google Maps Platform. | Not stored by Tower backend. The staff browser console can hold local diagnostic entries until the assistant closes the browser or clears devtools; Google Maps storage, if any, is governed by Google's terms and configuration. |
| Photos | JPEG image captured from caller camera on assistant request. | Let assistant inspect caller surroundings during assistance. | Caller device camera. | AWS (Lambda, S3); caller app; `tower-staff`. | S3 bucket in AWS region default `eu-central-1`; S3 lifecycle expiry after 1 day, with deletion happening asynchronously after expiry. |
| Local caller profile | First name, last name, gender, birthdate, phone, e-mail. | Give assistant context during call; feed contact/newsletter flow when chosen; prefill appointment booking when opened. | Caller app. | Azure Communication Services; `tower-staff`; Brevo if submitted; appointment booking website/tool if opened. | User device; staff browser console until the assistant closes the browser or clears devtools when logged during a call; Brevo account if submitted; website/booking provider and browser history if appointment booking is opened. |
| Backend user/profile table data | Username. | Store created Tower identities. | Backend. | AWS (API Gateway, Lambda, DynamoDB); `tower-staff` when a call is accepted. | DynamoDB in AWS region default `eu-central-1`. |
| Newsletter/contact form data | First name, last name, e-mail, newsletter choice. | Contact request or newsletter signup. | Caller app. | Brevo / sibforms. | Brevo account configuration. |
| Appointment booking handoff data | First name and e-mail in URL query parameters. | Open appointment booking with locally stored caller details prefilled. | Caller app local profile. | Appointment booking website/tool; possible browser/proxy/hosting logs. | Deployment-specific website/booking infrastructure; user's browser history; proxy/hosting logs if enabled. |
| Technical logs | Caller UUIDs, assistant usernames, photo keys, meeting IDs, timestamps, errors, staff browser console messages, and optional staff reverse-proxy request logs. | Operations, troubleshooting, security monitoring; current staff client-side diagnostics. | Backend; cloud services; staff browser; optional staff hosting reverse proxy. | AWS (CloudWatch, API Gateway, Lambda); assistant device/browser console; staff hosting provider if relative API calls are proxied. | CloudWatch Logs in AWS region default `eu-central-1` if emitted; staff browser console until the assistant closes the browser or clears devtools; deployment-specific staff hosting/proxy logs if enabled. |
| ACS call diagnostic logs | Call IDs, ACS user IDs, participant/call timestamps, call state changes, media/network quality metrics, SDK or service errors. | Operations, troubleshooting, quality diagnostics, security monitoring, and incident analysis for calls. | Azure Communication Services service and client SDK telemetry, when diagnostic logging is enabled. | Azure Communication Services; configured Azure diagnostics / Log Analytics workspace; administrators. | Configured Azure diagnostics / Log Analytics workspace and geography if enabled; default retention is 30 days unless the deployment changes it. |

### Processors and sub-processors to review per deployment

- AWS: API Gateway, AWS-managed CloudFront edge locations for the default edge-optimized API endpoint, Lambda, DynamoDB, S3, SES, CloudWatch Logs, and CloudFormation/SAM deployment artifacts.
- Microsoft Azure: Azure Communication Services, and optionally Log Analytics / diagnostic settings.
- Authentication server/provider for assistant accounts.
- Hosting provider for `tower-staff` static assets.
  If `REACT_APP_TOWER_API_ENDPOINT` is relative, this provider also runs the reverse proxy for protected backend API calls and must be assessed for provider identity, hosting location, request-log retention, and administrator/access controls.
  If the staff app uses an absolute backend URL, this provider is static-asset hosting only.
- Website/booking provider for appointment booking opened by the caller apps.
- Google Maps Platform for location display in the assistant web app.
- Brevo for newsletter/contact form submissions from the caller apps.

## Deployment-specific checklist

For each Tower deployment, fill in or verify:

1. Controller name and contact details.
2. AWS account, AWS region, stack name, API Gateway endpoint type (`EDGE` default or `REGIONAL`), and CloudWatch/API Gateway log retention.
3. Azure ACS resource geography and whether ACS diagnostics / Log Analytics are enabled.
4. Authentication server/provider for assistant accounts and its retention/deletion process.
5. Staff web app URL, `REACT_APP_TOWER_API_ENDPOINT` value, whether the hosting server proxies relative API requests, and whether proxy/static request logs are retained.
6. Appointment booking website/tool, provider, log retention, and URL query parameter handling.
7. Google Maps project/API key owner and applicable Maps terms.
8. Brevo account/list/form owner, opt-in process, and deletion process.
9. Administrator group and local operational procedure for manual deletion of caller UUID mappings, `UserProfiles` rows, ACS identities, and `CallRecords` and `Vouchers` rows that reference the caller username.
