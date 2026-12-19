[**tower-backend**](README.md)

***

[tower-backend](README.md) / dependencies

# dependencies

Runtime-selected cloud or local services used by the Lambda handlers.

## Type Aliases

### HandlerDependencies

> **HandlerDependencies** = `object`

Storage, communication identity, authentication, and e-mail services used by the handlers.

#### Properties

##### authenticate

> **authenticate**: (`token`) => `Promise`\<`string`\>

Resolve the assistant principal or reject an unauthorized request.

###### Parameters

###### token

`string`

Complete Basic authorization header supplied by the request.

###### Returns

`Promise`\<`string`\>

The username to use as the authorizer's principal ID.

##### communicationIdentityClient

> **communicationIdentityClient**: `Pick`\<`CommunicationIdentityClient`, `"createUser"` \| `"getToken"`\>

ACS operations used to create user identities and issue scoped access tokens.

##### ddb

> **ddb**: `Pick`\<`DynamoDBClient`, `"send"`\>

DynamoDB command sender for profiles, identities, requests, calls, and vouchers.

##### s3

> **s3**: `S3Client`

S3 client used to presign image upload and download URLs.

##### sendEmailConfirmation

> **sendEmailConfirmation**: (`recipient`) => `Promise`\<`void`\>

Notify an address that it has been linked to a Tower profile.

Local mode sends nothing; cloud mode skips sending when MAIL_FROM_ADDRESS is unset.
Configured mail delivery failures reject the promise.

###### Parameters

###### recipient

`string`

E-mail address linked to the profile.

###### Returns

`Promise`\<`void`\>

Completion of the notification attempt or the intentional no-op.

## Functions

### createDependencies()

> **createDependencies**(): [`HandlerDependencies`](#handlerdependencies)

Create local mocks under SAM Local, or real AWS and ACS clients otherwise.

Selects the environment before constructing clients.
Cloud authentication forwards the authorization header to AUTH_URL in a HEAD request
and accepts only HTTP 200; confirmation e-mails use SES when MAIL_FROM_ADDRESS is set.

#### Returns

[`HandlerDependencies`](#handlerdependencies)

A new set of handler dependencies configured from the process environment.
