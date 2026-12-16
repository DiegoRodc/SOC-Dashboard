import { handleRequest } from '@/demo/labStore'

// Public demo build (npm run build:demo): API calls are answered by the
// in-browser lab instead of the SOC backend.
export const isDemo = import.meta.env.VITE_DEMO === 'true'

async function request(path, options = {}) {
  if (isDemo) return handleRequest(path, options)

  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  })

  if (!response.ok) {
    throw new Error(`API request failed: ${response.status}`)
  }

  return response.json()
}

export const getStats = () => request('/stats')
export const getHosts = () => request('/hosts')
export const getEvents = () => request('/events')
export const getAlerts = () => request('/alerts')
export const getAlert = (id) => request(`/alerts/${id}`)

export const updateAlertStatus = (id, status) =>
  request(`/alerts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  })
