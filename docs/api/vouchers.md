[**tower-backend**](README.md)

***

[tower-backend](README.md) / vouchers

# vouchers

Voucher terms, configuration parsing, redemption lifetimes, and canonical code generation.

## Interfaces

### VoucherType

A display preset or an assistant-supplied voucher's immutable terms.

#### Properties

##### minutes

> **minutes**: `number`

Positive whole number of minutes granted by the voucher.

##### name

> **name**: `string`

Display name, stored verbatim rather than interpreted by the backend.

##### validityDays

> **validityDays**: `number`

Positive whole number of fixed 24-hour days starting at redemption.

## Variables

### SECONDS\_PER\_DAY

> `const` **SECONDS\_PER\_DAY**: `86400` = `86_400`

Number of seconds in a fixed day, independent of time zone and daylight saving.

***

### VOUCHER\_REDEMPTION\_DAYS

> `const` **VOUCHER\_REDEMPTION\_DAYS**: `1460` = `1460`

Number of fixed days after creation during which an unused voucher can be redeemed.

## Functions

### generateVoucherCode()

> **generateVoucherCode**(): `string`

Generate a cryptographically random code; persistence must still enforce uniqueness.

#### Returns

`string`

Eight uppercase letters or digits, excluding I, O, 0, and 1, formatted as XXXX-XXXX.

***

### isVoucherCode()

> **isVoucherCode**(`value`): `value is string`

Accept only complete, canonical voucher codes, excluding ambiguous I, O, 0 and 1.

#### Parameters

##### value

`unknown`

Untrusted value to check without trimming or case conversion.

#### Returns

`value is string`

Whether the value is a code in the uppercase XXXX-XXXX format.

***

### isVoucherType()

> **isVoucherType**(`value`): `value is VoucherType`

Check voucher terms without consulting the advertised presets.

Requires a nonblank name of at most 256 characters and positive safe integers for minutes and validityDays.
The latest validity end, including the redemption window, must remain before year 10000.

#### Parameters

##### value

`unknown`

Untrusted value to check for the required voucher terms.

#### Returns

`value is VoucherType`

Whether the value satisfies the voucher-term constraints.

***

### parseVoucherTypes()

> **parseVoucherTypes**(`value`): [`VoucherType`](#vouchertype)[]

Parse trusted NAME_20m_30d configuration verbatim; unset or empty values advertise no presets.

Entries are comma-separated, names are not trimmed, and this does not apply the isVoucherType constraints.

#### Parameters

##### value

`string` \| `undefined`

VOUCHER_TYPES configuration containing name, minutes, and validity-days presets.

#### Returns

[`VoucherType`](#vouchertype)[]

The advertised presets in configuration order, or an empty list when unset or empty.

#### Throws

If any entry fails to match the expected NAME_minutesm_validityDaysd syntax.
