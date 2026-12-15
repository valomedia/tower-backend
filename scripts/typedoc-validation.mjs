// Copyright (c) 2026 valo.media GmbH
// All rights reserved.

import {basename} from 'node:path';
import {Application, Converter, makeRecursiveVisitor, ReflectionKind} from '../src/node_modules/typedoc/dist/index.js';

/** Find an anonymous declaration through type wrappers, without entering other declarations. */
function containsDeclaration(type, declaration) {
    let found = false;
    type?.visit(makeRecursiveVisitor({
        reflection(type) {
            if (type.declaration === declaration) {found = true;}
        }
    }));
    return found;
}

/** Determine ownership from the nearest source-backed symbol, including external declarations. */
function isProjectOwned(project, reflection, packages) {
    for (let owner = reflection; owner; owner = owner.parent) {
        const symbol = project.getSymbolIdFromReflection(owner);
        // Inferred properties may have source-less symbols with an incidental root-package name.
        if (symbol?.fileName) {return packages.includes(symbol.packageName);}
    }
    return false;
}

/**
 * Reject automatic file imports and require comments on project-owned declarations skipped by TypeDoc.
 * Built-in notDocumented validation skips parameter descendants, source-less declarations,
 * and the unregistered parameters of index signatures.
 * Anonymous type containers and external SDK/standard-library declarations are not API entries.
 *
 * @param app TypeDoc application loading this validation plugin.
 */
export function load(app) {
    // Keep the reference source-only: configured Markdown and frontmatter children use separate loaders.
    // Check after TypeDoc reloads options, but before any converter/README/document loader can read files.
    // Throw rather than merely logging: event dispatch would otherwise continue into those loaders.
    app.on(Application.EVENT_BOOTSTRAP_END, () => {
        if (basename(app.options.getValue('readme')) !== 'none'
            || app.options.getValue('projectDocuments').length) {
            throw new Error(
                'API docs: README inputs and projectDocuments are disabled; '
                + 'keep readme set to "none", omit projectDocuments, and write documentation in source comments '
                + 'to avoid including unstaged or private files.'
            );
        }
    });
    // Intercept the shared include boundary before TypeDoc reads any file.
    // Creation events and validation run after expansion.
    // Reject every include so recursive includes cannot reach unstaged files either.
    app.converter.includePlugin.checkIncludeTagsParts = (reflection, _relative, parts) => {
        for (const part of parts) {
            if (part.kind === 'inline-tag' && ['@include', '@includeCode'].includes(part.tag)) {
                const owner = reflection.getFriendlyFullName() || 'project README';
                app.logger.error(
                    `API docs: ${part.tag} is disabled in ${owner}; `
                    + 'write documentation inline to avoid including unstaged or private files.'
                );
            }
        }
    };
    // @document has a separate loader which reads targets before creation events fire.
    // Blocking this boundary also prevents recursive frontmatter children from being read.
    app.converter.processDocumentTags = reflection => {
        if (reflection.comment?.getTags('@document').length) {
            app.logger.error(
                `API docs: @document is disabled in ${reflection.getFriendlyFullName()}; `
                + 'write documentation inline to avoid including unstaged or private files.'
            );
        }
    };
    app.converter.on(Converter.EVENT_RESOLVE_END, ({project}) => {
        const packages = app.options.getValue('packagesRequiringDocumentation');
        for (const reflection of Object.values(project.reflections)) {
            const owner = reflection.parent;
            // Built-in validation sees only the immediate anonymous constructor wrapper's comment.
            // Normalize it after @param distribution, but before built-in validation runs.
            if (reflection.kindOf(ReflectionKind.Constructor) && reflection.name === '__type'
                && owner?.kindOf(ReflectionKind.Property | ReflectionKind.Parameter)
                && owner.hasComment() && containsDeclaration(owner.type, reflection)
                && isProjectOwned(project, reflection, packages)) {
                reflection.comment ??= owner.comment.clone();
            }
        }
    });
    app.on(Application.EVENT_VALIDATE_PROJECT, project => {
        // Markdown links/images register media during parsing, but files are only copied during rendering.
        // Reject copying altogether, including staged assets and escapes through the tooling symlink.
        // Links to rendered declarations/documents and external URLs do not register media paths.
        if ([...project.files.getMediaPaths()].length) {
            app.logger.error(
                'API docs: local media copying is disabled; '
                + 'link to rendered declarations or external URLs instead of local files.'
            );
        }
        const packages = app.options.getValue('packagesRequiringDocumentation');
        for (const reflection of Object.values(project.reflections)) {
            // Functions and accessors carry comments on signatures; Markdown documents are not declarations.
            if (reflection.kindOf(ReflectionKind.TypeLiteral | ReflectionKind.SignatureContainer
                | ReflectionKind.Document)) {continue;}
            if (!isProjectOwned(project, reflection, packages)) {continue;}
            // Index parameters have no registered reflection or symbol; ownership comes from the signature.
            if (reflection.kindOf(ReflectionKind.IndexSignature)) {
                for (const parameter of reflection.parameters ?? []) {
                    if (!parameter.hasComment()) {
                        app.logger.validationWarning(
                            `${parameter.getFriendlyFullName()} (Parameter) has no doc-comment.`
                        );
                    }
                }
            }
            let parent = reflection.parent;
            while (parent && !parent.kindOf(ReflectionKind.Parameter)) {parent = parent.parent;}
            // Synthetic constructors and mapped properties may have no symbol or a source-less symbol.
            const sourceLess = !project.getSymbolIdFromReflection(reflection)?.fileName;
            if (!parent && !sourceLess) {continue;}

            let commentOwner = reflection.parent;
            // Inline callbacks/constructors use their parameter/property comment, not the anonymous wrapper.
            if (reflection.kindOf(ReflectionKind.CallSignature | ReflectionKind.ConstructorSignature)
                && (commentOwner?.kindOf(ReflectionKind.TypeLiteral)
                    || (commentOwner?.kindOf(ReflectionKind.Constructor) && commentOwner.name === '__type'))) {
                commentOwner = commentOwner.parent;
            }
            if (reflection.hasComment()
                || (reflection.kindOf(ReflectionKind.SomeSignature) && commentOwner?.hasComment())) {continue;}

            app.logger.validationWarning(
                `${reflection.getFriendlyFullName()} (${ReflectionKind[reflection.kind]}) has no doc-comment.`
            );
        }
    });
}
