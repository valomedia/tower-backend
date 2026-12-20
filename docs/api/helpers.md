[**tower-backend**](README.md)

***

[tower-backend](README.md) / helpers

# helpers

Request parsing, response construction, record conversion, and opening-hours utilities.

## Interfaces

### AssistanceRequestRecord

Minimal queued assistance request reconstructed from a DynamoDB item.

#### Properties

##### startDateTime

> **startDateTime**: `Date`

Date and time when the user first requested assistance.

##### user

> **user**: `object`

Identity of the user waiting for assistance, without profile or ACS fields.

###### username

> **username**: `string`

Internal username used as the assistance request's key.

***

### OpeningHoursConfig

Regular weekly hours and date-specific exceptions used to build a daily schedule.

#### Properties

##### extraHours

> **extraHours**: `string`[][]

Additional intervals with local start and end timestamps formatted as YYYY-MM-DDTHH:MM.
These are included on their start date, even on holidays.

##### holidays

> **holidays**: `string`[]

Dates formatted as YYYY-MM-DD on which regular weekly hours are suppressed.

##### hours?

> `optional` **hours?**: `string`[][][]

Seven daily lists of local-time intervals, indexed from Sunday (0) to Saturday (6).
Each interval contains a start and end time formatted as HH:MM.
Omission contributes no regular intervals to the calculation.

***

### UserRecord

User profile and ACS identity reconstructed from DynamoDB attributes.

#### Properties

##### birthdate?

> `optional` **birthdate?**: `string`

Birthdate, conventionally formatted as YYYY-MM-DD, if stored.

##### communicationUserId

> **communicationUserId**: `string`

Azure Communication Services user identifier.

##### email?

> `optional` **email?**: `string`

Preferred contact e-mail address, if stored.

##### firstName?

> `optional` **firstName?**: `string`

Given name, if stored.

##### gender?

> `optional` **gender?**: `string`

Gender, if stored.

##### lastName?

> `optional` **lastName?**: `string`

Family name, if stored.

##### phone?

> `optional` **phone?**: `string`

Preferred contact phone number, if stored.

##### username

> **username**: `string`

Internal username shared by the profile and communication-identity records.

## Functions

### assistanceRequestFromItem()

> **assistanceRequestFromItem**(`item`): [`AssistanceRequestRecord`](#assistancerequestrecord) \| `undefined`

Reconstruct a queued request when its required attributes exist and its TTL has not passed.

#### Parameters

##### item

\{\[`key`: `string`\]: \{ `N?`: `string`; `S?`: `string`; \} \| `undefined`; \}

DynamoDB attributes containing Username, DateTime, and TTL in epoch seconds.

#### Returns

[`AssistanceRequestRecord`](#assistancerequestrecord) \| `undefined`

The minimal request, or undefined for missing attributes or a TTL before the current second.

***

### calculateOpeningHours()

> **calculateOpeningHours**(`date`, `config`): `Date`[][]

Calculate opening hours for a given date.

Regular intervals are omitted on holidays, but extra intervals remain in effect.
Returned dates use the process's local time zone; intervals are neither sorted nor merged.

#### Parameters

##### date

`string`

The date to calculate the opening hours for, formatted as YYYY-MM-DD.

##### config

[`OpeningHoursConfig`](#openinghoursconfig)

The regular hours, extra hours, and holidays to use for the calculation.

#### Returns

`Date`[][]

A list of time intervals, each specified by a tuple of a start and end Date.

***

### isUUID()

> **isUUID**(`uuid`): `` uuid is `${string}-${string}-${string}-${string}-${string}` ``

Check for a case-insensitive, hyphenated UUID shape without restricting version or variant.

#### Parameters

##### uuid

`any`

Value to test for the 8-4-4-4-12 hexadecimal format.

#### Returns

`` uuid is `${string}-${string}-${string}-${string}-${string}` ``

Whether the value is a string with the expected UUID shape.

***

### isValidEmail()

> **isValidEmail**(`email`): `boolean`

Check whether a string is a syntactically valid e-mail address.

This is a deliberately loose check, intended only to reject obvious typos. It does not guarantee that the address
actually exists or accepts mail.

#### Parameters

##### email

`string`

The string to validate.

#### Returns

`boolean`

true if the string looks like a valid e-mail address, false otherwise.

***

### request()

> **request**(`event`): \{\[`key`: `string`\]: `any`; \} \| `undefined`

Parse a JSON request body without validating its fields.

Arrays and null pass the object check as well as ordinary JSON objects.

#### Parameters

##### event

Request event carrying the JSON-encoded body.

###### body

`string`

JSON-encoded request body; base64 decoding is not performed.

#### Returns

The parsed object, array, or null; undefined for invalid JSON or other primitive values.

##### Type Literal

\{\[`key`: `string`\]: `any`; \}

##### Index Signature

\[`key`: `string`\]: `any`

Unvalidated value read from the parsed body by property name.

***

`undefined`

***

### response()

> **response**(`statusCode`, `contentType`, `body`, `isBase64Encoded?`): `object`

Build an API Gateway-style response without serializing or encoding its body.

#### Parameters

##### statusCode

`number`

HTTP status code to return.

##### contentType

`string`

Media type of the response body.

##### body

`any`

Response payload, passed through unchanged; serialize JSON before calling.

##### isBase64Encoded?

`boolean` = `false`

Whether the supplied body is already base64-encoded.

#### Returns

The response envelope consumed by API Gateway.

##### body

> **body**: `any`

Caller-supplied payload, with no automatic serialization or encoding.

##### headers

> **headers**: `object`

HTTP headers describing the response body.

###### headers.Content-Type

> **Content-Type**: `string` = `contentType`

Media type supplied by the caller.

##### isBase64Encoded

> **isBase64Encoded**: `boolean`

Whether API Gateway should decode the body from base64.

##### statusCode

> **statusCode**: `number`

HTTP status code returned to the caller.

***

### userFromItem()

> **userFromItem**(`item`): [`UserRecord`](#userrecord) \| `undefined`

Reconstruct a user from combined profile and communication-identity attributes.

#### Parameters

##### item

\{\[`key`: `string`\]: \{ `N?`: `string`; `S?`: `string`; \} \| `undefined`; \}

DynamoDB attributes containing Username, CommunicationUserId, and optional profile fields.

#### Returns

[`UserRecord`](#userrecord) \| `undefined`

The user, or undefined if either required identity attribute is absent or empty.

***

### userIdToUsername()

> **userIdToUsername**(`uuid`): `string`

Get the username for a given UUID.

End users currently do not need to create an account. Instead, each device will register for a random UUID when the
user first uses the service. Since we normally have human-readable usernames, we need to map this UUID to the actual
username to be used internally.
The mapping lowercases the UUID and prefixes it with the string "user_".

#### Parameters

##### uuid

`` `${string}-${string}-${string}-${string}-${string}` ``

The UUID to calculate the username for.

#### Returns

`string`

The username to use for the user with the given UUID.
