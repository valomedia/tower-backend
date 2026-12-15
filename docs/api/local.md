[**tower-backend**](README.md)

***

[tower-backend](README.md) / local

# local

Local storage clients, mock ACS tokens, and syntax-only Basic authentication for SAM Local.

## Functions

### createLocalDependencies()

> **createLocalDependencies**(): [`HandlerDependencies`](dependencies.md#handlerdependencies)

Create the dependencies of the handlers for the local development server.

Storage is DynamoDB Local and S3Mock, ACS is mocked, any well-formed Basic token authenticates,
and no e-mail is sent. Call this only in local mode.

#### Returns

[`HandlerDependencies`](dependencies.md#handlerdependencies)

Dependencies that never reach a cloud service.

***

### createLocalIdentityClient()

> **createLocalIdentityClient**(): `Pick`\<`CommunicationIdentityClient`, `"createUser"` \| `"getToken"`\>

Supply the ACS identity methods used by the handlers without any network requests.
JWT-shaped fixtures carry realistic identity/expiry fields but invalid signatures;
they can be decoded by clients, never used to authorize real calls or media sessions.
Instantiate only in local mode.

#### Returns

`Pick`\<`CommunicationIdentityClient`, `"createUser"` \| `"getToken"`\>

ACS-compatible createUser and getToken methods producing local-only fixtures.

***

### getLocalPrincipalId()

> **getLocalPrincipalId**(`token`): `string` \| `undefined`

Parse a well-formed UTF-8 Basic token, accepting any username/password pair locally.
This validates syntax, not passwords, and must never authorize production requests.
Invalid tokens return undefined; an empty username maps to local-assistant.
Padded and unpadded canonical Base64 are accepted, but control characters are not.

#### Parameters

##### token

`unknown`

Complete Basic authorization header to validate syntactically.

#### Returns

`string` \| `undefined`

The decoded username, local-assistant for an empty username, or undefined for invalid syntax.

***

### isLocal()

> **isLocal**(`env?`): `boolean`

Tell whether the function runs in the local development server.

SAM sets AWS_SAM_LOCAL in every container it starts locally; deployed functions never have it.
Every `sam local` run therefore uses the mocks below and accepts any Basic credentials.

#### Parameters

##### env?

`Readonly`\<`Record`\<`string`, `string` \| `undefined`\>\> = `process.env`

The environment to check, which defaults to that of the process.

#### Returns

`boolean`

Whether to use the local dependencies instead of the cloud services.
