/**
 * Browser build of the app for local UI work: `npm run web`.
 * Android is unaffected; Metro never reads this file or any `.web.*` module.
 */
import { fileURLToPath } from 'node:url';
import { defineConfig, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';

const here = (path) => normalizePath(fileURLToPath(new URL(path, import.meta.url)));
const SRC = here('./src/');
/** Local copy of the infra/links Worker for testing accounts. Unset = accounts are off. */
const ONLINE_WORKER = process.env.SINC_ONLINE_WORKER ?? '';
/** Local copy of the infra/telemetry Worker for the dashboard of an admin. */
const ADMIN_WORKER = process.env.SINC_ADMIN_WORKER ?? '';
const MAX_BODY_BYTES = 64 * 1024;

/** Adapts Metro-flavoured source under src/ to browser ES modules. */
function sincSource() {
  return {
    name: 'sinc-source',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!file.startsWith(SRC) || !/\.tsx?$/.test(file)) return null;
      let out = code;

      // Never let browser sessions register installs with the live worker.
      if (file === `${SRC}app/config.ts`) {
        out = out.replace(/telemetryEndpoint: '[^']*'/, "telemetryEndpoint: ''");
        if (!out.includes("telemetryEndpoint: ''")) {
          this.error('Could not disable telemetryEndpoint for the web build');
        }
      }

      if (file === `${SRC}app/config.ts`) {
        const endpoint = ONLINE_WORKER ? '/__online' : '';
        out = out.replace(/onlineEndpoint: '[^']*'/, `onlineEndpoint: '${endpoint}'`);
        const admin = ADMIN_WORKER ? '/__admin' : '';
        out = out.replace(/adminEndpoint: '[^']*'/, `adminEndpoint: '${admin}'`);
        if (
          !out.includes(`onlineEndpoint: '${endpoint}'`) ||
          !out.includes(`adminEndpoint: '${admin}'`)
        ) {
          this.error('Could not replace the online endpoints for the web build');
        }
      }

      // Lazy require() calls become namespace imports.
      const imports = [];
      out = out.replace(/\brequire\((['"])([^'"]+)\1\)/g, (_match, _quote, specifier) => {
        const name = `__sincRequire${imports.length}`;
        imports.push(`import * as ${name} from '${specifier}';`);
        return name;
      });
      if (imports.length > 0) out = `${out}\n${imports.join('\n')}\n`;

      out = out.replace(/from (['"])react-native\1/g, `from '/web/react-native.ts'`);
      return out === code ? null : { code: out, map: null };
    },
  };
}

/** Dev-server equivalent of SincHttpModule.kt: a GET or JSON POST without CORS. */
function sincHttpProxy() {
  return {
    name: 'sinc-http-proxy',
    configureServer(server) {
      server.middlewares.use('/__sinc/http', async (req, res) => {
        const fail = (status, message) => {
          res.statusCode = status;
          res.end(message);
        };
        // Only this page may use the proxy, not other sites open in the browser.
        const host = req.headers.host ?? '';
        if (
          req.method !== 'POST' ||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
          req.headers.origin !== `http://${host}`
        ) {
          return fail(403, 'Forbidden');
        }
        try {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length > MAX_BODY_BYTES) return fail(413, 'Request too large');
          }
          const {
            url,
            userAgent,
            accept,
            timeoutMs,
            headers,
            binary,
            body: requestBody,
          } = JSON.parse(raw);
          if (!/^https?:$/.test(new URL(url).protocol)) return fail(400, 'Unsupported URL');
          const isPost = typeof requestBody === 'string';
          const upstream = await fetch(url, {
            method: isPost ? 'POST' : 'GET',
            body: isPost ? requestBody : undefined,
            headers: {
              ...(isPost ? { 'Content-Type': 'application/json' } : {}),
              ...headers,
              'User-Agent': userAgent,
              ...(accept ? { Accept: accept } : {}),
            },
            signal: AbortSignal.timeout(Math.min(Math.max(timeoutMs ?? 10_000, 1_000), 120_000)),
          });
          const body = binary
            ? Buffer.from(await upstream.arrayBuffer()).toString('base64')
            : await upstream.text();
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              status: upstream.status,
              body,
              contentType: upstream.headers.get('content-type'),
            })
          );
        } catch (error) {
          fail(502, error instanceof Error ? error.message : 'Request failed');
        }
      });
    },
  };
}

const webExtensions = ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.json'];

export default defineConfig({
  plugins: [sincSource(), sincHttpProxy(), react()],
  define: { __DEV__: 'true', global: 'globalThis', 'process.env.NODE_ENV': '"development"' },
  resolve: {
    extensions: webExtensions,
    dedupe: ['react', 'react-dom', 'react-native-web'],
    alias: [
      { find: /^react-native$/, replacement: 'react-native-web' },
      {
        find: /^@react-native\/assets-registry\/registry$/,
        replacement: 'react-native-web/dist/modules/AssetRegistry',
      },
      { find: /^react-native-linear-gradient$/, replacement: here('./web/linear-gradient.tsx') },
      { find: /^react-native-keychain$/, replacement: here('./web/keychain.ts') },
    ],
  },
  optimizeDeps: {
    entries: ['index.html'],
    esbuildOptions: { resolveExtensions: webExtensions, loader: { '.js': 'jsx' } },
  },
  server: {
    port: 5173,
    strictPort: true,
    host: 'localhost',
    cors: false,
    proxy: {
      ...(ONLINE_WORKER && {
        '/__online': {
          target: ONLINE_WORKER,
          rewrite: (path) => path.replace('/__online', '/api'),
        },
      }),
      ...(ADMIN_WORKER && {
        '/__admin': {
          target: ADMIN_WORKER,
          rewrite: (path) => path.replace('/__admin', '/admin'),
        },
      }),
    },
    // An Android build writes HTML reports there, which would reload the page.
    watch: { ignored: ['**/android/**'] },
  },
});
