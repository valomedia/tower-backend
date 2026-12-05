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

import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {S3Client} from '@aws-sdk/client-s3';
import {SendEmailCommand, SESv2Client} from '@aws-sdk/client-sesv2';
import {CommunicationIdentityClient} from '@azure/communication-identity';
import {AzureKeyCredential} from '@azure/core-auth';
import https from 'node:https';
import {createLocalDependencies, getLocalConfig} from './local';

export type HandlerDependencies = {
    ddb: Pick<DynamoDBClient, 'send'>;
    s3: S3Client;
    communicationIdentityClient: Pick<CommunicationIdentityClient, 'createUser' | 'getToken'>;
    authenticate: (token: string) => Promise<string>;
    sendEmailConfirmation: (recipient: string) => Promise<void>;
};

// Select the environment once, before constructing any cloud clients.
export const createDependencies = (): HandlerDependencies => {
    const localConfig = getLocalConfig();
    if (localConfig) {return createLocalDependencies(localConfig);}

    const region = process.env.AWS_REGION!;
    const authUrl = process.env.AUTH_URL!;
    const mailFromAddress = process.env.MAIL_FROM_ADDRESS;
    const ses = new SESv2Client({region});
    return {
        ddb: new DynamoDBClient({region}),
        s3: new S3Client({region}),
        communicationIdentityClient: new CommunicationIdentityClient(
            process.env.COMMUNICATION_SERVICES_ENDPOINT!,
            new AzureKeyCredential(process.env.COMMUNICATION_SERVICES_ACCESSKEY!)
        ),
        async authenticate(token) {
            const principalId = Buffer.from(token.split(' ')[1], 'base64').toString('utf-8').split(':')[0];
            return new Promise((resolve, reject) =>
                https.request(authUrl, {method: 'HEAD', headers: {authorization: token}}, res => {
                    if (res.statusCode === 200) {resolve(principalId);}
                    else {reject('Unauthorized');}
                }).on('error', () => {
                    console.error('Failed to reach authentication server!');
                    reject('Unauthorized');
                }).end()
            );
        },
        async sendEmailConfirmation(recipient) {
            if (!mailFromAddress) {
                console.warn('MAIL_FROM_ADDRESS is not configured; skipping confirmation e-mail');
                return;
            }
            await ses.send(new SendEmailCommand({
                FromEmailAddress: mailFromAddress,
                Destination: {ToAddresses: [recipient]},
                Content: {
                    Simple: {
                        Subject: {Data: 'Deine E-Mail-Adresse wurde verknüpft', Charset: 'UTF-8'},
                        Body: {
                            Text: {
                                Data:
                                    'Hallo,\n\n' +
                                    'deine E-Mail-Adresse wurde mit einem Tower-Profil verknüpft.\n\n' +
                                    'Falls du das nicht warst, melde dich bitte unter webmaster@tower-assist.de.\n\n' +
                                    'Viele Grüße\n' +
                                    'Dein Tower-Team\n',
                                Charset: 'UTF-8'
                            }
                        }
                    }
                }
            }));
        }
    };
};
