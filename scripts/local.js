#!/usr/bin/env node
/*
 * Copyright (c) 2026 valo.media GmbH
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

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {spawn} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const yaml = require('js-yaml');
const paths = require('../config/paths');

const region = 'eu-central-1';
const credentials = {accessKeyId: 'local', secretAccessKey: 'local'};
const port = 3002;
const samPort = 3003;
// Fixed by compose.yaml.
const network = 'tower-local';
const bucket = 'tower-local-uploads';
const dynamodbEndpoint = 'http://127.0.0.1:8000';
const template = path.join(paths.project, 'template.yaml');
// Compose would otherwise read the deployment defaults in .env.
const compose = ['compose', '--file', path.join(paths.project, 'compose.yaml'), '--env-file', os.devNull];

function run(command, args, {signal, inherit = false, timeout = 0, ...options} = {}) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
        const grouped = process.platform !== 'win32';
        const child = spawn(command, args, {...options, detached: grouped,
            stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe']});
        let stdout = '', stderr = '', termination, timedOut = false;
        function kill(killSignal) {
            if (!child.pid) {return;}
            try {
                if (grouped) {process.kill(-child.pid, killSignal);}
                else {child.kill(killSignal);}
            } catch (error) {if (error.code !== 'ESRCH') {throw error;}}
        }
        async function terminate() {
            kill('SIGTERM');
            // Descendants can outlive the group leader; finish escalation before cleanup.
            await delay(5000);
            kill('SIGKILL');
        }
        function stop() {termination ??= terminate(); termination.catch(reject);}
        const timer = timeout ? setTimeout(() => {timedOut = true; stop();}, timeout) : undefined;
        signal?.addEventListener('abort', stop, {once: true});
        child.stdout?.on('data', data => {stdout += data;});
        child.stderr?.on('data', data => {stderr += data;});
        child.once('error', reject);
        child.once('close', async (code, exitSignal) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', stop);
            try {
                await termination;
                if (signal?.aborted) {reject(signal.reason);}
                else if (code !== 0 || timedOut) {
                    reject(new Error(`${command} ${args[0]} failed (${timedOut ? 'timeout' : exitSignal || code})\n${stderr}`));
                } else {resolve(stdout.trim());}
            } catch (error) {reject(error);}
        });
    });
}

// SAM resolves each table's !Ref to its logical ID, so that is the local table name.
function tableDefinitions(source) {
    const schema = yaml.DEFAULT_SCHEMA.extend(['scalar', 'sequence', 'mapping'].map(kind =>
        new yaml.Type('!', {kind, multi: true, construct: value => value})));
    const keys = ['AttributeDefinitions', 'KeySchema', 'BillingMode', 'GlobalSecondaryIndexes',
        'LocalSecondaryIndexes', 'ProvisionedThroughput'];
    return Object.entries(yaml.load(source, {schema}).Resources)
        .filter(([, resource]) => resource.Type === 'AWS::DynamoDB::Table')
        .map(([name, resource]) => ({TableName: name, ...Object.fromEntries(
            Object.entries(resource.Properties).filter(([key]) => keys.includes(key)))}));
}

function endToEndHeaders(headers) {
    const excluded = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
        'te', 'trailer', 'transfer-encoding', 'upgrade',
        ...(headers.connection || '').toLowerCase().split(',').map(name => name.trim())];
    return Object.fromEntries(Object.entries(headers).filter(([name]) => !excluded.includes(name)));
}

async function startLocalProxy() {
    const server = http.createServer((request, response) => {
        let receivedResponse = false;
        // Any origin may use the disposable local API; credentialed requests rule out a wildcard.
        const cors = request.headers.origin === undefined ? {} : {
            'access-control-allow-origin': request.headers.origin, 'access-control-allow-credentials': 'true',
            'access-control-allow-headers': request.headers['access-control-request-headers'], vary: 'Origin'};
        if (cors['access-control-allow-headers'] === undefined) {delete cors['access-control-allow-headers'];}
        // tower-staff calls the API under /api; SAM serves it at the root.
        const samPath = request.url.replace(/^\/api(?:\/|(?=\?|$))/, '/');
        const upstream = http.request({hostname: '127.0.0.1', port: samPort, agent: false,
            method: request.method, path: samPath, headers: endToEndHeaders(request.headers)}, incoming => {
            receivedResponse = true;
            const headers = {...endToEndHeaders(incoming.headers), ...cors};
            // SAM omits GatewayResponses and CORS on early authorizer failures.
            if (incoming.statusCode === 401) {headers['www-authenticate'] ??= 'Basic';}
            response.writeHead(incoming.statusCode, headers);
            incoming.on('error', error => response.destroy(error));
            incoming.pipe(response);
        });
        upstream.on('error', () => {
            request.unpipe(upstream);
            request.resume();
            // An upload-side EPIPE must not overwrite an early 401.
            if (!receivedResponse && !response.destroyed) {
                response.writeHead(502, {...cors, 'content-type': 'application/json'});
                response.end(JSON.stringify({message: 'Cannot reach SAM local API'}));
            }
        });
        request.on('error', () => upstream.destroy());
        response.on('close', () => upstream.destroy());
        request.pipe(upstream);
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {server.removeListener('error', reject); resolve();});
    });
    return () => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
    });
}

async function removeDockerResources() {
    async function cleanup(args) {
        try {return await run('docker', args, {timeout: 60_000});}
        catch (error) {console.error(`Local Docker cleanup failed: ${error.message}`); process.exitCode ||= 1;}
    }
    // A killed SAM leaves its Lambda containers attached, which would block removing the network.
    const lambdas = await cleanup(['ps', '--all', '--quiet', '--filter', `network=${network}`,
        '--filter', 'label=sam.cli.container.type=lambda']);
    if (lambdas) {await cleanup(['rm', '--force', ...lambdas.split(/\s+/)]);}
    await cleanup([...compose, 'down', '--volumes', '--timeout', '0']);
}

async function main() {
    const controller = new AbortController();
    const signal = controller.signal;
    for (const [name, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
        process.on(name, () => {process.exitCode = code; controller.abort(new Error(`Stopped by ${name}`));});
    }
    let ddb, closeProxy, resourcesRequested = false;
    try {
        await run('sam', ['--version'], {signal, timeout: 15_000});
        // Emulating another architecture is slow and exhausts the functions' memory limit during init.
        const architecture = {aarch64: 'arm64', arm64: 'arm64', x86_64: 'x86_64', amd64: 'x86_64'}[
            await run('docker', ['info', '--format', '{{.Architecture}}'], {signal, timeout: 15_000})];
        // The template's CodeUri is build/, whatever BUILD_PATH says.
        await run('npm', ['run', 'build'], {cwd: paths.project, inherit: true, signal,
            env: {...process.env, BUILD_PATH: path.join(paths.project, 'build')}});
        resourcesRequested = true;
        // Recreate services a killed run left behind so that every start has empty storage.
        await run('docker', [...compose, 'up', '--detach', '--force-recreate', '--wait', '--wait-timeout', '90'],
            {inherit: true, signal});
        // The build installs this SDK dependency; do not require it before it finishes.
        const {DynamoDBClient, CreateTableCommand} = require('../src/node_modules/@aws-sdk/client-dynamodb');
        ddb = new DynamoDBClient({region, credentials, endpoint: dynamodbEndpoint, maxAttempts: 1,
            requestHandler: {connectionTimeout: 1000, requestTimeout: 5000, throwOnRequestTimeout: true}});
        for (const definition of tableDefinitions(await fs.readFile(template, 'utf8'))) {
            await ddb.send(new CreateTableCommand(definition), {abortSignal: signal});
        }
        closeProxy = await startLocalProxy();
        console.log(`\nLocal-only API: http://127.0.0.1:${port}`);
        console.log('Any Basic credentials work. ACS is mocked; mail is disabled. Ctrl+C removes containers and data.\n');
        // Dummy credentials keep SAM from handing real ones to the functions.
        // A shell variable overrides the same-named function variable; the bucket's logical ID is no valid bucket name.
        await run('sam', ['local', 'start-api', '--template', template, '--region', region,
            '--port', String(samPort), '--docker-network', network, '--parameter-overrides',
            'AuthUrl=https://unused.invalid', 'Tz=Europe/Berlin', 'SourceUrl=https://github.com/valomedia/tower-backend',
            ...(architecture ? [`Architecture=${architecture}`] : [])], {cwd: paths.project, inherit: true, signal,
            env: {...process.env, AWS_ACCESS_KEY_ID: credentials.accessKeyId,
                AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey, SAM_CLI_TELEMETRY: '0', UPLOAD_BUCKET: bucket}});
    } finally {
        await closeProxy?.().catch(error => {console.error(error.message); process.exitCode ||= 1;});
        ddb?.destroy();
        // Discover even interrupted Docker creates; cleanup must not use the cancelled signal.
        if (resourcesRequested) {await removeDockerResources();}
    }
}

main().catch(error => {
    console.error(error.message);
    if (error.cause) {console.error(error.cause.message);}
    process.exitCode ||= 1;
});
