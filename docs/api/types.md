[**tower-backend**](README.md)

***

[tower-backend](README.md) / types

# types

User profiles, communication tokens, and assistance-request data shared by the handlers.

## Interfaces

### AssistanceRequest

A User along with the Date the User requested assistance.

#### Properties

##### startDateTime

> **startDateTime**: `Date`

The date and time at which the user requested the assistance.

##### user

> **user**: `object`

The User requesting assistance.

This isn't always a fully populated user-object to save database requests.

###### username

> **username**: `string`

Internal username identifying the user waiting for assistance.

***

### User

A user associated with a CommunicationsUserIdentifier.

#### Extends

- `CommunicationUserIdentifier`
- [`UserProfile`](#userprofile)

#### Properties

##### birthdate?

> `optional` **birthdate?**: `string`

The birthdate of the user (formatted as YYYY-MM-DD), if known.

###### Inherited from

[`UserProfile`](#userprofile).[`birthdate`](#birthdate-1)

##### email?

> `optional` **email?**: `string`

The preferred e-mail address for contacting the user, if known.

###### Inherited from

[`UserProfile`](#userprofile).[`email`](#email-1)

##### firstName?

> `optional` **firstName?**: `string`

The given name of the user, if known.

###### Inherited from

[`UserProfile`](#userprofile).[`firstName`](#firstname-1)

##### gender?

> `optional` **gender?**: `string`

The gender of the user, if known.

###### Inherited from

[`UserProfile`](#userprofile).[`gender`](#gender-1)

##### lastName?

> `optional` **lastName?**: `string`

The family name of the user, if known.

###### Inherited from

[`UserProfile`](#userprofile).[`lastName`](#lastname-1)

##### phone?

> `optional` **phone?**: `string`

The preferred phone number for calling the user, if known.

###### Inherited from

[`UserProfile`](#userprofile).[`phone`](#phone-1)

##### username

> **username**: `string`

The username of the user.

###### Inherited from

[`UserProfile`](#userprofile).[`username`](#username-1)

***

### UserProfile

Profile information for a user.

#### Extended by

- [`User`](#user-1)

#### Properties

##### birthdate?

> `optional` **birthdate?**: `string`

The birthdate of the user (formatted as YYYY-MM-DD), if known.

##### email?

> `optional` **email?**: `string`

The preferred e-mail address for contacting the user, if known.

##### firstName?

> `optional` **firstName?**: `string`

The given name of the user, if known.

##### gender?

> `optional` **gender?**: `string`

The gender of the user, if known.

##### lastName?

> `optional` **lastName?**: `string`

The family name of the user, if known.

##### phone?

> `optional` **phone?**: `string`

The preferred phone number for calling the user, if known.

##### username

> **username**: `string`

The username of the user.

***

### UserToken

A User associated with an access token.

#### Extends

- `CommunicationAccessToken`

#### Properties

##### user

> **user**: [`User`](#user-1)

The User this UserToken is for.
