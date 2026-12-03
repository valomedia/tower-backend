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

const yaml = require('js-yaml');
const path = require('node:path');

const region = 'eu-central-1';
const credentials = {accessKeyId: 'local', secretAccessKey: 'local'};
const bucket = 'tower-local-uploads';

// Preserve CloudFormation intrinsics when converting the deployment template to JSON.
const schema = yaml.DEFAULT_SCHEMA.extend(
    ['Ref', 'GetAtt', 'Sub', 'Not', 'Equals'].flatMap(tag =>
        ['scalar', 'sequence'].map(kind => new yaml.Type(`!${tag}`, {
            kind,
            construct: value => ({[tag === 'Ref' ? tag : `Fn::${tag}`]:
                tag === 'GetAtt' && typeof value === 'string' ? value.split('.') : value})
        }))
    )
);

/** Parse the deployment template without losing the CloudFormation references SAM needs. */
function readTemplate(source) {
    return yaml.load(source, {schema});
}

/** Read only opt-in launcher settings; deployment env and secrets files are never loaded. */
function localSettings(env = process.env) {
    const port = Number(env.TOWER_LOCAL_PORT || 3001);
    const samPort = Number(env.TOWER_LOCAL_SAM_PORT || 3002);
    const s3Port = Number(env.TOWER_LOCAL_S3_PORT || 4569);
    const ports = [port, samPort, s3Port];
    for (const value of ports) {
        if (!Number.isInteger(value) || value < 1024 || value > 65535) {
            throw new Error('Local ports must be integers between 1024 and 65535');
        }
    }
    if (new Set(ports).size !== ports.length) {throw new Error('API, SAM and S3 ports must differ');}
    const origin = env.TOWER_LOCAL_ORIGIN || 'http://localhost:3000';
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
        throw new Error('TOWER_LOCAL_ORIGIN must be a single HTTP(S) origin without a trailing slash');
    }
    return {port, samPort, s3Port, origin};
}

/**
 * Clone the deployment template for SAM local, preserving routes and authorizers.
 * Replace cloud resources and credentials with disposable local equivalents.
 * The input remains unchanged; the returned template must never be deployed.
 * codeUri is relative to the generated template, so SAM can remap it to the Docker host.
 */
function createLocalTemplate(template, codeUri, settings) {
    const local = structuredClone(template);
    delete local.Conditions;
    delete local.Outputs;
    const defaults = {
        AuthUrl: 'https://unused.invalid',
        AllowOrigin: settings.origin,
        StageName: 'Local',
        Tz: 'Europe/Berlin',
        SourceUrl: 'https://github.com/valomedia/tower-backend'
    };
    for (const [name, parameter] of Object.entries(local.Parameters)) {
        parameter.Default = defaults[name] ?? parameter.Default ?? '';
    }
    const values = Object.fromEntries(Object.entries(local.Parameters).map(([name, parameter]) => [name, parameter.Default]));
    for (const [name, resource] of Object.entries(local.Resources)) {
        if (resource.Type === 'AWS::DynamoDB::Table') {values[name] = name;}
        if (resource.Type === 'AWS::S3::Bucket') {values[name] = bucket;}
        if (resource.Type === 'AWS::Serverless::Function') {
            resource.Properties.CodeUri = codeUri;
            delete resource.Properties.Policies;
        } else if (resource.Type !== 'AWS::Serverless::Api') {
            delete local.Resources[name];
        }
    }
    const environment = local.Globals.Function.Environment.Variables;
    for (const [name, value] of Object.entries(environment)) {
        if (typeof value === 'object') {
            if (!value.Ref || values[value.Ref] === undefined) {
                throw new Error(`Cannot resolve local environment variable ${name}`);
            }
            environment[name] = String(values[value.Ref]);
        }
    }
    Object.assign(environment, {
        TOWER_LOCAL: 'true',
        TOWER_LOCAL_DYNAMODB_ENDPOINT: 'http://dynamodb:8000',
        TOWER_LOCAL_S3_ENDPOINT: `http://127.0.0.1:${settings.s3Port}`,
        MAIL_FROM_ADDRESS: '',
        COMMUNICATION_SERVICES_ENDPOINT: '',
        COMMUNICATION_SERVICES_ACCESSKEY: ''
    });
    local.Resources.TowerApi.Properties.Cors.AllowHeaders = "'Authorization,Content-Type'";
    return local;
}

/**
 * Derive CreateTable inputs from the deployment schema, using logical IDs as local names.
 * Copy only DynamoDB API properties, not CloudFormation-only settings such as TTL.
 */
function tableDefinitions(template) {
    const properties = ['AttributeDefinitions', 'KeySchema', 'BillingMode', 'GlobalSecondaryIndexes',
        'LocalSecondaryIndexes', 'ProvisionedThroughput'];
    return Object.entries(template.Resources)
        .filter(([, resource]) => resource.Type === 'AWS::DynamoDB::Table')
        .map(([name, resource]) => ({
            TableName: name,
            ...Object.fromEntries(properties.filter(key => resource.Properties[key] !== undefined)
                .map(key => [key, structuredClone(resource.Properties[key])]))
        }));
}

/**
 * Keep process tools/Docker settings but remove ambient AWS, SAM and deployment configuration.
 * The caller must create empty aws-config and aws-credentials files in directory first.
 * Dummy credentials and disabled metadata lookup prevent SAM from discovering cloud accounts.
 */
function isolatedEnvironment(environmentNames, directory, env = process.env) {
    const isolated = Object.fromEntries(Object.entries(env).filter(([name]) =>
        !/^(AWS_|SAM_|TOWER_LOCAL)/.test(name) && !environmentNames.includes(name)
    ));
    return {
        ...isolated,
        AWS_ACCESS_KEY_ID: credentials.accessKeyId,
        AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
        AWS_REGION: region,
        AWS_DEFAULT_REGION: region,
        AWS_CONFIG_FILE: path.join(directory, 'aws-config'),
        AWS_SHARED_CREDENTIALS_FILE: path.join(directory, 'aws-credentials'),
        AWS_EC2_METADATA_DISABLED: 'true',
        SAM_CLI_TELEMETRY: '0'
    };
}

/**
 * Keep both SAM's API and Docker-published Lambda runtime ports on host loopback.
 * In the host-networked DooD devcontainer, translate the template's base directory
 * to the host workspace; relative CodeUri values then mount the host's build output.
 * Do not translate paths used by SAM itself to read the template or AWS config files.
 */
function samArguments(root, directory, settings, network, env = process.env) {
    const args = ['local', 'start-api', '--template', path.join(directory, 'template.json'),
        '--config-file', path.join(directory, 'samconfig.toml'), '--region', region,
        '--host', '127.0.0.1', '--port', String(settings.samPort),
        '--container-host', '127.0.0.1', '--container-host-interface', '127.0.0.1',
        '--docker-network', network];
    const hostWorkspace = env.TOWER_LOCAL_HOST_WORKSPACE;
    if (hostWorkspace !== undefined) {
        // The optional devcontainer runs Linux; Windows hosts must open a WSL workspace.
        if (!hostWorkspace.startsWith('/') || hostWorkspace.startsWith('//') || /[\\\x00-\x1f]/.test(hostWorkspace)) {
            throw new Error('TOWER_LOCAL_HOST_WORKSPACE must be an absolute POSIX host workspace path (use WSL on Windows)');
        }
        const relative = path.relative(root, directory);
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw new Error('Local template directory must be inside the workspace');
        }
        args.push('--docker-volume-basedir', path.posix.join(hostWorkspace, ...relative.split(path.sep)));
    }
    return args;
}

module.exports = {region, credentials, bucket, readTemplate, localSettings, createLocalTemplate,
    tableDefinitions, isolatedEnvironment, samArguments};
