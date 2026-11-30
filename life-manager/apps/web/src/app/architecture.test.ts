/**
 * Keeps the one-folder-per-domain layout honest by scanning every import under `src/`:
 *
 * - `features/<a>/**` may import `shared/**`, its own folder, and another feature only through
 *   that feature's `index.ts` (`features/<b>`), never a deep path such as `features/<b>/api`.
 * - `app/**` and `main.tsx` reach features only through their `index.ts` as well (the global
 *   `styles.css` may still `@import` a feature's own stylesheet).
 * - `shared/**` is the bottom layer: it imports neither `features/` nor `app/`.
 * - `features/**` never import `app/**` (the shell depends on features, not the reverse).
 * - Nothing imports the pre-restructure folders (`src/pages`, `src/components`, `src/api`,
 *   `src/store`) or the old root `src/App.tsx` / `src/router.tsx`, and those no longer exist.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const THIS_FILE = 'app/architecture.test.ts';
const REMOVED_DIRS = ['pages', 'components', 'api', 'store'];
const REMOVED_ROOT_MODULES = ['App', 'router'];

// `import x from '…'`, `export … from '…'`, `import '…'`, `import('…')`, `vi.mock('…')`.
const SPECIFIER_RE =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bvi\.(?:mock|doMock|importActual)\(\s*)(['"])([^'"\n]+)\1/g;

/** `src`-relative module id: posix path without extension and without a trailing `/index`. */
function toModuleId(srcRelativePath: string): string {
  const withoutExt = srcRelativePath.replace(/\.(tsx?|jsx?|mjs|css)$/, '');
  return withoutExt === 'index' ? '' : withoutExt.replace(/\/index$/, '');
}

function resolveRelative(fromFile: string, specifier: string): string {
  return toModuleId(path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier)));
}

function featureOf(moduleId: string): string | null {
  const match = /^features\/([^/]+)/.exec(moduleId);
  return match ? match[1]! : null;
}

/**
 * Returns why importing `specifier` from `fromFile` (both relative to `src/`) breaks the layout,
 * or `null` when the import is allowed. Package imports (`react`, `@hermes/ui`, …) are allowed.
 */
function layoutViolation(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) {
    return /^(src|@)\//.test(specifier) ? `path alias "${specifier}" is not configured` : null;
  }
  const target = resolveRelative(fromFile, specifier);
  if (target.startsWith('..')) return `"${specifier}" escapes src/`;

  const topLevel = target.split('/')[0]!;
  if (REMOVED_DIRS.includes(topLevel) || REMOVED_ROOT_MODULES.includes(target)) {
    return `"${specifier}" points at the removed src/${target} (use app/, shared/ or features/)`;
  }

  const fromFeature = featureOf(fromFile);
  const targetFeature = featureOf(target);

  if (fromFile.startsWith('shared/') && (targetFeature || topLevel === 'app')) {
    return `shared/ must not depend on ${topLevel === 'app' ? 'app/' : `features/${targetFeature}`}`;
  }
  if (fromFeature && topLevel === 'app') {
    return `features/${fromFeature} must not depend on app/ ("${specifier}")`;
  }
  // The global stylesheet (`styles.css`) gathers each feature's own stylesheet with `@import`.
  const isStylesheetImport = fromFile.endsWith('.css') && specifier.endsWith('.css');
  if (
    targetFeature &&
    targetFeature !== fromFeature &&
    target !== `features/${targetFeature}` &&
    !isStylesheetImport
  ) {
    return `deep import into features/${targetFeature} ("${specifier}"): import from its index.ts instead`;
  }
  return null;
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(tsx?|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function scanImports(): Array<{ file: string; specifier: string }> {
  const found: Array<{ file: string; specifier: string }> = [];
  for (const full of listSourceFiles(SRC_DIR)) {
    const file = path.relative(SRC_DIR, full).split(path.sep).join('/');
    if (file === THIS_FILE) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (file.endsWith('.css')) {
      for (const m of text.matchAll(/@import\s+(['"])([^'"]+)\1/g)) {
        found.push({ file, specifier: m[2]! });
      }
      continue;
    }
    for (const m of text.matchAll(SPECIFIER_RE)) {
      found.push({ file, specifier: m[2]! });
    }
  }
  return found;
}

describe('web architecture: one folder per page domain', () => {
  it('flags deep cross-feature imports, layer inversions and the removed folders', () => {
    // Allowed.
    expect(layoutViolation('features/hermes/HermesPage.tsx', './components/Composer')).toBeNull();
    expect(layoutViolation('features/hermes/components/Transcript.tsx', '../api')).toBeNull();
    expect(layoutViolation('features/courses/CoursesPage.tsx', '../todos')).toBeNull();
    expect(layoutViolation('features/courses/CoursesPage.tsx', '../todos/index')).toBeNull();
    expect(layoutViolation('features/courses/api.ts', '../../shared/api/http')).toBeNull();
    expect(layoutViolation('app/router.tsx', '../features/finance')).toBeNull();
    expect(layoutViolation('app/shell/AppShell.tsx', '../../features/companion')).toBeNull();
    expect(layoutViolation('main.tsx', './app/App')).toBeNull();
    expect(layoutViolation('styles.css', './features/hermes/hermes.css')).toBeNull();
    expect(layoutViolation('features/todos/api.ts', '@hermes/api-client')).toBeNull();

    // Deep imports into another feature.
    expect(
      layoutViolation('features/hermes/HermesPage.tsx', '../todos/components/TaskInspectorModal'),
    ).toMatch(/deep import into features\/todos/);
    expect(layoutViolation('features/dashboard/components/X.tsx', '../../hermes/api')).toMatch(
      /deep import into features\/hermes/,
    );
    expect(layoutViolation('app/shell/QuickCaptureModal.tsx', '../../features/todos/api')).toMatch(
      /deep import into features\/todos/,
    );

    // Layer inversions.
    expect(layoutViolation('shared/api/http.ts', '../../features/todos')).toMatch(/shared\//);
    expect(layoutViolation('shared/format.ts', '../app/App')).toMatch(/shared\//);
    expect(layoutViolation('features/todos/TodosPage.tsx', '../../app/shell/AppShell')).toMatch(
      /must not depend on app/,
    );

    // Removed pre-restructure folders and modules.
    expect(layoutViolation('features/todos/TodosPage.tsx', '../../api/client')).toMatch(/removed/);
    expect(layoutViolation('app/router.tsx', '../pages/TodosPage')).toMatch(/removed/);
    expect(layoutViolation('main.tsx', './components/shell/AppShell')).toMatch(/removed/);
    expect(layoutViolation('main.tsx', './store/appStore')).toMatch(/removed/);
    expect(layoutViolation('main.tsx', './App')).toMatch(/removed/);
    expect(layoutViolation('features/x/y.ts', 'src/shared/format')).toMatch(/alias/);
  });

  it('src/ follows the layout rules', () => {
    const imports = scanImports();
    // Guard against a broken scanner silently passing.
    expect(imports.length).toBeGreaterThan(300);
    expect(imports.some((i) => i.file === 'app/router.tsx' && i.specifier === '../features/todos')).toBe(
      true,
    );

    const violations = imports
      .map(({ file, specifier }) => {
        const reason = layoutViolation(file, specifier);
        return reason ? `${file}: ${reason}` : null;
      })
      .filter((v): v is string => v !== null);
    expect(violations).toEqual([]);
  });

  it('the pre-restructure folders are gone and every feature has an index.ts', () => {
    for (const dir of REMOVED_DIRS) {
      expect(fs.existsSync(path.join(SRC_DIR, dir)), `src/${dir} should not exist`).toBe(false);
    }
    for (const mod of REMOVED_ROOT_MODULES) {
      expect(fs.existsSync(path.join(SRC_DIR, `${mod}.tsx`)), `src/${mod}.tsx moved to app/`).toBe(
        false,
      );
    }
    const features = fs
      .readdirSync(path.join(SRC_DIR, 'features'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(features).toEqual([
      'companion',
      'config',
      'courses',
      'dashboard',
      'finance',
      'goals',
      'hermes',
      'knights',
      'routines',
      'todos',
    ]);
    for (const feature of features) {
      expect(
        fs.existsSync(path.join(SRC_DIR, 'features', feature, 'index.ts')),
        `features/${feature}/index.ts`,
      ).toBe(true);
    }
  });
});
