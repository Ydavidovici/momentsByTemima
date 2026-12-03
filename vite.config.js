import {defineConfig, loadEnv} from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), '')
  const authUrl = env.AUTH_SERVICE_URL || 'http://localhost:4000'
  const portalUrl = env.PORTAL_SERVICE_URL || 'http://localhost:4010'

  return {
    plugins: [react()],
    // Local stand-in for host nginx: /api/auth/* goes to auth-service with the
    // prefix stripped, the rest of /api to portal-service. (No auth_request
    // gate locally.) Not used in mock mode, which never calls the network.
    server: {
      proxy: {
        '/api/auth': {target: authUrl, changeOrigin: true, rewrite: (path) => path.replace(/^\/api\/auth/, '')},
        '/api': {target: portalUrl, changeOrigin: true},
      },
    },
  }
})
