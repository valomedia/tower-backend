/*
 * Copyright (c) 2023-2026 valo.media GmbH
 * All rights reserved.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * Local storage clients, mock ACS tokens, and syntax-only Basic authentication for SAM Local.
 *
 * @module
 */

import type {CommunicationIdentityClient} from '@azure/communication-identity';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {S3Client} from '@aws-sdk/client-s3';
import {randomUUID} from 'node:crypto';
import type {HandlerDependencies} from './dependencies';

/**
 * DynamoDB Local, by its service name on the network SAM attaches the functions to. Fixed by compose.yaml.
 */
const dynamodbEndpoint = 'http://dynamodb:8000';

/**
 * S3Mock, by the port it publishes on the developer's machine. Fixed by compose.yaml.
 *
 * This endpoint is browser-facing: handlers only presign URLs and never contact storage themselves.
 */
const s3Endpoint = 'http://127.0.0.1:4569';

/**
 * Tell whether the function runs in the local development server.
 *
 * SAM sets AWS_SAM_LOCAL in every container it starts locally; deployed functions never have it.
 * Every `sam local` run therefore uses the mocks below and accepts any Basic credentials.
 *
 * @param env  The environment to check, which defaults to that of the process.
 *
 * @returns Whether to use the local dependencies instead of the cloud services.
 */
export const isLocal = (env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
    env.AWS_SAM_LOCAL === 'true';

/**
 * Create the dependencies of the handlers for the local development server.
 *
 * Storage is DynamoDB Local and S3Mock, ACS is mocked, any well-formed Basic token authenticates,
 * and no e-mail is sent. Call this only in local mode.
 *
 * @returns Dependencies that never reach a cloud service.
 */
export const createLocalDependencies = (): HandlerDependencies => {
    const options = {region: process.env.AWS_REGION!, credentials: {accessKeyId: 'local', secretAccessKey: 'local'}};
    return {
        ddb: new DynamoDBClient({...options, endpoint: dynamodbEndpoint}),
        s3: new S3Client({...options, endpoint: s3Endpoint, forcePathStyle: true}),
        communicationIdentityClient: createLocalIdentityClient(),
        async authenticate(token) {
            const principalId = getLocalPrincipalId(token);
            if (!principalId) {throw 'Unauthorized';}
            return principalId;
        },
        async sendEmailConfirmation() {}
    };
};

/**
 * Supply the ACS identity methods used by the handlers without any network requests.
 * JWT-shaped fixtures carry realistic identity/expiry fields but invalid signatures;
 * they can be decoded by clients, never used to authorize real calls or media sessions.
 * Instantiate only in local mode.
 *
 * @returns ACS-compatible createUser and getToken methods producing local-only fixtures.
 */
export const createLocalIdentityClient = (): Pick<CommunicationIdentityClient, 'createUser' | 'getToken'> => ({
    async createUser() {
        return {communicationUserId: `8:acs:local-${randomUUID()}`};
    },
    async getToken(user, scopes, options) {
        const issuedAt = Math.floor(Date.now() / 1000);
        const expiresAt = issuedAt + (options?.tokenExpiresInMinutes ?? 1440) * 60;
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const header = encode({alg: 'RS256', typ: 'JWT', kid: 'tower-local-invalid'});
        const payload = encode({
            iss: 'tower-local',
            sub: user.communicationUserId,
            iat: issuedAt,
            nbf: issuedAt,
            exp: expiresAt,
            scp: scopes,
            towerLocal: true
        });
        // Deliberately not a cryptographic signature.
        // These tokens are only decodable fixtures and cannot authorize ACS calls.
        const signature = Buffer.from('LOCAL_ONLY_INVALID_SIGNATURE').toString('base64url');
        return {token: `${header}.${payload}.${signature}`, expiresOn: new Date(expiresAt * 1000)};
    }
});

/**
 * Parse a well-formed UTF-8 Basic token, accepting any username/password pair locally.
 * This validates syntax, not passwords, and must never authorize production requests.
 * Invalid tokens return undefined; an empty username maps to local-assistant.
 * Padded and unpadded canonical Base64 are accepted, but control characters are not.
 *
 * @param token Complete Basic authorization header to validate syntactically.
 * @returns The decoded username, local-assistant for an empty username, or undefined for invalid syntax.
 */
export const getLocalPrincipalId = (token: unknown): string | undefined => {
    if (typeof token !== 'string') {return undefined;}
    const match = token.match(/^Basic +([A-Za-z0-9+/]+={0,2})$/i);
    if (!match || match[0] !== token) {return undefined;}

    const bytes = Buffer.from(match[1], 'base64');
    const canonical = bytes.toString('base64');
    if (match[1] !== canonical && match[1] !== canonical.replace(/=+$/, '')) {return undefined;}
    const credentials = bytes.toString('utf8');
    if (!Buffer.from(credentials, 'utf8').equals(bytes)
        || [...credentials].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
        return undefined;
    }
    const separator = credentials.indexOf(':');
    if (separator < 0) {return undefined;}
    return credentials.slice(0, separator) || 'local-assistant';
};
