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
const path = require('node:path');
const http = require('node:http');
const {spawn} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {randomUUID} = require('node:crypto');
const yaml = require('js-yaml');

const region = 'eu-central-1';
const credentials = {accessKeyId: 'local', secretAccessKey: 'local'};
const bucket = 'tower-local-uploads';
const runLabel = 'tower.local.run';
// renovate: datasource=docker depName=amazon/dynamodb-local
const dynamodbImage = 'amazon/dynamodb-local:3.3.0';
// renovate: datasource=docker depName=adobe/s3mock
const s3Image = 'adobe/s3mock:5.1.0';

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

async function waitUntilReady(name, check, signal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    let lastError;
    try {
        while (true) {
            deadline.throwIfAborted();
            try {await check(deadline); deadline.throwIfAborted(); return;}
            catch (error) {lastError = error; deadline.throwIfAborted();}
            await delay(500, undefined, {signal: deadline});
        }
    } catch {
        signal.throwIfAborted();
        throw new Error(`${name} did not become ready within 90 seconds`, {cause: lastError});
    }
}

function localSettings() {
    const port = Number(process.env.TOWER_LOCAL_PORT || 3002);
    const samPort = Number(process.env.TOWER_LOCAL_SAM_PORT || 3003);
    const s3Port = Number(process.env.TOWER_LOCAL_S3_PORT || 4569);
    const ports = [port, samPort, s3Port];
    if (ports.some(port => !Number.isInteger(port) || port < 1024 || port > 65535) || new Set(ports).size !== 3) {
        throw new Error('Local ports must be distinct integers between 1024 and 65535');
    }
    const origin = process.env.TOWER_LOCAL_ORIGIN || 'http://localhost:3001';
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
        throw new Error('TOWER_LOCAL_ORIGIN must be a single HTTP(S) origin without a trailing slash');
    }
    return {port, samPort, s3Port, origin};
}

// Preserve CloudFormation intrinsics for SAM, but replace cloud resources with local storage.
function prepareTemplate(source, codeUri, settings) {
    const schema = yaml.DEFAULT_SCHEMA.extend(['Ref', 'GetAtt', 'Sub', 'Not', 'Equals'].flatMap(tag =>
        ['scalar', 'sequence'].map(kind => new yaml.Type(`!${tag}`, {kind, construct: value => ({
            [tag === 'Ref' ? tag : `Fn::${tag}`]: tag === 'GetAtt' && typeof value === 'string' ? value.split('.') : value
        })}))));
    const template = yaml.load(source, {schema});
    delete template.Conditions;
    delete template.Outputs;
    const values = {AuthUrl: 'https://unused.invalid', AllowOrigin: settings.origin, StageName: 'Local',
        Tz: 'Europe/Berlin', SourceUrl: 'https://github.com/valomedia/tower-backend'};
    for (const [name, parameter] of Object.entries(template.Parameters)) {
        parameter.Default = values[name] ?? parameter.Default ?? '';
        values[name] = parameter.Default;
    }
    const tables = [];
    const tableKeys = ['AttributeDefinitions', 'KeySchema', 'BillingMode', 'GlobalSecondaryIndexes',
        'LocalSecondaryIndexes', 'ProvisionedThroughput'];
    for (const [name, resource] of Object.entries(template.Resources)) {
        if (resource.Type === 'AWS::DynamoDB::Table') {
            values[name] = name;
            tables.push({TableName: name, ...Object.fromEntries(Object.entries(resource.Properties)
                .filter(([key]) => tableKeys.includes(key)))});
        }
        if (resource.Type === 'AWS::S3::Bucket') {values[name] = bucket;}
        if (resource.Type === 'AWS::Serverless::Function') {
            resource.Properties.CodeUri = codeUri;
            delete resource.Properties.Policies;
        } else if (resource.Type !== 'AWS::Serverless::Api') {delete template.Resources[name];}
    }
    const environment = template.Globals.Function.Environment.Variables;
    for (const [name, value] of Object.entries(environment)) {
        if (typeof value !== 'object') {continue;}
        if (!value.Ref || values[value.Ref] === undefined) {throw new Error(`Cannot resolve local variable ${name}`);}
        environment[name] = String(values[value.Ref]);
    }
    Object.assign(environment, {TOWER_LOCAL: 'true', TOWER_LOCAL_DYNAMODB_ENDPOINT: 'http://dynamodb:8000',
        TOWER_LOCAL_S3_ENDPOINT: `http://127.0.0.1:${settings.s3Port}`, MAIL_FROM_ADDRESS: '',
        COMMUNICATION_SERVICES_ENDPOINT: '', COMMUNICATION_SERVICES_ACCESSKEY: ''});
    template.Resources.TowerApi.Properties.Cors.AllowHeaders = "'Authorization,Content-Type'";
    return {template, tables};
}

function endToEndHeaders(headers) {
    const excluded = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
        'te', 'trailer', 'transfer-encoding', 'upgrade',
        ...(headers.connection || '').toLowerCase().split(',').map(name => name.trim())];
    return Object.fromEntries(Object.entries(headers).filter(([name]) => !excluded.includes(name)));
}

async function startLocalProxy({port, samPort, origin}) {
    const cors = {'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true'};
    const server = http.createServer((request, response) => {
        let receivedResponse = false;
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

async function removeDockerResources(name) {
    async function cleanup(args) {
        try {return await run('docker', args, {timeout: 15_000});}
        catch (error) {console.error(`Local Docker cleanup failed: ${error.message}`); process.exitCode ||= 1;}
    }
    const ownership = `label=${runLabel}=${name}`;
    const services = await cleanup(['ps', '--all', '--quiet', '--no-trunc', '--filter', ownership]);
    if (services) {await cleanup(['rm', '--force', ...services.split(/\s+/)]);}
    const networks = await cleanup(['network', 'ls', '--quiet', '--no-trunc', '--filter', ownership]);
    for (const network of networks?.split(/\s+/).filter(Boolean) ?? []) {
        // Never remove unrelated attachments or SAM containers belonging to other runs.
        const lambdas = await cleanup(['ps', '--all', '--quiet', '--no-trunc', '--filter', `network=${network}`,
            '--filter', 'label=sam.cli.container.type=lambda']);
        if (lambdas) {await cleanup(['rm', '--force', ...lambdas.split(/\s+/)]);}
        await cleanup(['network', 'rm', network]);
    }
}

async function main() {
    const root = path.resolve(__dirname, '..');
    const settings = localSettings();
    const controller = new AbortController();
    const signal = controller.signal;
    for (const [name, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
        process.on(name, () => {process.exitCode = code; controller.abort(new Error(`Stopped by ${name}`));});
    }
    const name = `tower-local-${randomUUID()}`;
    let directory, ddb, s3, closeProxy, resourcesRequested = false;
    try {
        await run('sam', ['--version'], {signal, timeout: 15_000});
        await run('docker', ['info'], {signal, timeout: 15_000});
        await fs.mkdir(path.join(root, '.local'), {recursive: true});
        directory = await fs.mkdtemp(path.join(root, '.local/run-'));
        const {template, tables} = prepareTemplate(await fs.readFile(path.join(root, 'template.yaml'), 'utf8'),
            path.relative(directory, path.join(root, 'build')), settings);
        for (const file of ['aws-config', 'aws-credentials']) {await fs.writeFile(path.join(directory, file), '');}
        await fs.writeFile(path.join(directory, 'samconfig.toml'), 'version = 0.1\n');
        await fs.writeFile(path.join(directory, 'template.json'), JSON.stringify(template, null, 2));
        const environmentNames = Object.keys(template.Globals.Function.Environment.Variables);
        // No deployment env files, ambient credentials, or shared SAM configuration.
        const env = {...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
            !/^(AWS_|SAM_|TOWER_LOCAL)/.test(key) && !environmentNames.includes(key))),
            AWS_ACCESS_KEY_ID: credentials.accessKeyId, AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
            AWS_REGION: region, AWS_DEFAULT_REGION: region, AWS_EC2_METADATA_DISABLED: 'true', SAM_CLI_TELEMETRY: '0',
            AWS_CONFIG_FILE: path.join(directory, 'aws-config'), AWS_SHARED_CREDENTIALS_FILE: path.join(directory, 'aws-credentials')};
        const samArgs = ['local', 'start-api', '--template', path.join(directory, 'template.json'),
            '--config-file', path.join(directory, 'samconfig.toml'), '--region', region,
            '--host', '127.0.0.1', '--port', String(settings.samPort), '--container-host', '127.0.0.1',
            '--container-host-interface', '127.0.0.1', '--docker-network', name];
        const hostWorkspace = process.env.TOWER_LOCAL_HOST_WORKSPACE;
        if (hostWorkspace !== undefined) {
            if (!hostWorkspace.startsWith('/') || hostWorkspace.startsWith('//') || /[\\\x00-\x1f]/.test(hostWorkspace)) {
                throw new Error('TOWER_LOCAL_HOST_WORKSPACE must be an absolute POSIX host workspace path (use WSL on Windows)');
            }
            samArgs.push('--docker-volume-basedir', path.join(hostWorkspace, path.relative(root, directory)));
        }
        await run('npm', ['run', 'build'], {cwd: root, env: {...env, BUILD_PATH: path.join(root, 'build')}, inherit: true, signal});
        resourcesRequested = true;
        const ownership = `${runLabel}=${name}`;
        await run('docker', ['network', 'create', '--label', ownership, name], {signal, timeout: 30_000});
        await run('docker', ['run', '--detach', '--rm', '--name', `${name}-db`, '--label', ownership,
            '--network', name, '--network-alias', 'dynamodb', '--publish', '127.0.0.1::8000',
            dynamodbImage, '-jar', 'DynamoDBLocal.jar', '-inMemory', '-sharedDb'], {signal, timeout: 300_000});
        await run('docker', ['run', '--detach', '--rm', '--name', `${name}-s3`, '--label', ownership,
            '--publish', `127.0.0.1:${settings.s3Port}:9090`, s3Image], {signal, timeout: 300_000});
        const binding = await run('docker', ['port', `${name}-db`, '8000/tcp'], {signal, timeout: 15_000});
        if (!/^127\.0\.0\.1:[0-9]+$/.test(binding)) {throw new Error(`Unexpected DynamoDB port binding: ${binding}`);}
        // The build installs these SDK dependencies; do not require them before it finishes.
        const {DynamoDBClient, ListTablesCommand, CreateTableCommand} = require('../src/node_modules/@aws-sdk/client-dynamodb');
        const {S3Client, ListBucketsCommand, CreateBucketCommand} = require('../src/node_modules/@aws-sdk/client-s3');
        const clientOptions = {region, credentials, maxAttempts: 1,
            requestHandler: {connectionTimeout: 1000, requestTimeout: 2000, throwOnRequestTimeout: true}};
        ddb = new DynamoDBClient({...clientOptions, endpoint: `http://${binding}`});
        s3 = new S3Client({...clientOptions, endpoint: `http://127.0.0.1:${settings.s3Port}`, forcePathStyle: true});
        await waitUntilReady('DynamoDB Local', abortSignal => ddb.send(new ListTablesCommand({}), {abortSignal}), signal);
        await waitUntilReady('S3Mock', abortSignal => s3.send(new ListBucketsCommand({}), {abortSignal}), signal);
        for (const definition of tables) {await ddb.send(new CreateTableCommand(definition), {abortSignal: signal});}
        await s3.send(new CreateBucketCommand({Bucket: bucket}), {abortSignal: signal});
        closeProxy = await startLocalProxy(settings);
        console.log(`\nLocal-only API: http://127.0.0.1:${settings.port}`);
        console.log('Any Basic credentials work. ACS is mocked; mail is disabled. Ctrl+C removes containers and data.\n');
        await run('sam', samArgs, {cwd: root, env, inherit: true, signal});
    } finally {
        await closeProxy?.().catch(error => {console.error(error.message); process.exitCode ||= 1;});
        ddb?.destroy();
        s3?.destroy();
        // Discover even interrupted Docker creates; cleanup must not use the cancelled signal.
        if (resourcesRequested) {await removeDockerResources(name);}
        if (directory) {await fs.rm(directory, {recursive: true, force: true});}
    }
}

main().catch(error => {
    console.error(error.message);
    if (error.cause) {console.error(error.cause.message);}
    process.exitCode ||= 1;
});
