import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { createServer } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { fetchVideoRecommendations } from '../src/lib/videoRecommendations.js'

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const currentVideoId = '64b000000000000000000001'
const recommendation = {
  _id: '64b000000000000000000002',
  title: 'Recommended Video',
  thumbnail: 'https://example.test/thumbnail.jpg',
  duration: 14.8,
  views: 36,
  createdAt: '2026-01-01T00:00:00.000Z',
  owner: {
    _id: '64b000000000000000000003',
    username: 'creator',
    fullName: 'Creator Name',
    avatar: 'https://example.test/avatar.jpg',
  },
}

let viteServer
let VideoCard

before(async () => {
  viteServer = await createServer({
    root: frontendRoot,
    configFile: path.join(frontendRoot, 'vite.config.js'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  ;({ default: VideoCard } = await viteServer.ssrLoadModule('/src/components/VideoCard.jsx'))
})

after(async () => {
  await viteServer?.close()
})

test('fetches and preserves valid recommendations in API order', async () => {
  const calls = []
  const videos = [recommendation, { ...recommendation, _id: currentVideoId }, null]
  const result = await fetchVideoRecommendations({
    async get(...args) {
      calls.push(args)
      return { data: { statusCode: 200, data: videos } }
    },
  }, { videoId: currentVideoId, limit: 8 })

  assert.equal(calls[0][0], '/recommendations')
  assert.deepEqual(calls[0][1], { params: { limit: 8, videoId: currentVideoId } })
  assert.deepEqual(result.map((video) => video._id), [recommendation._id])
  assert.equal(result[0].uploadedAt, recommendation.createdAt)
})

test('returns an empty list when the endpoint returns no recommendations', async () => {
  const result = await fetchVideoRecommendations({
    get: async () => ({ data: { statusCode: 200, data: [] } }),
  }, { limit: 8 })

  assert.deepEqual(result, [])
})

test('propagates API errors for the page to display', async () => {
  const failure = new Error('Service unavailable')
  await assert.rejects(
    fetchVideoRecommendations({ get: async () => { throw failure } }, { limit: 8 }),
    failure,
  )
})

test('refetches with the new video ID and requested limit', async () => {
  const calls = []
  const apiClient = {
    async get(_path, config) {
      calls.push(config.params)
      return { data: { data: [recommendation] } }
    },
  }

  const first = await fetchVideoRecommendations(apiClient, { videoId: currentVideoId, limit: 8 })
  const nextVideoId = '64b000000000000000000004'
  const second = await fetchVideoRecommendations(apiClient, { videoId: nextVideoId, limit: 8 })

  assert.deepEqual(calls, [
    { videoId: currentVideoId, limit: 8 },
    { videoId: nextVideoId, limit: 8 },
  ])
  assert.equal(first[0]._id, recommendation._id)
  assert.equal(second[0]._id, recommendation._id)
})

test('discards a response after the requesting video becomes stale', async () => {
  let resolveRequest
  let isCurrent = true
  const request = fetchVideoRecommendations({
    get: () => new Promise((resolve) => { resolveRequest = resolve }),
  }, { videoId: currentVideoId, limit: 8, isCurrent: () => isCurrent })

  isCurrent = false
  resolveRequest({ data: { data: [recommendation] } })

  assert.equal(await request, null)
})

test('renders a recommendation using the existing VideoCard component', () => {
  const markup = renderToString(createElement(
    MemoryRouter,
    null,
    createElement(VideoCard, { video: recommendation }),
  ))

  assert.match(markup, /Recommended Video/)
  assert.match(markup, /creator/)
  assert.match(markup, /36(?:<!-- -->)? views/)
  assert.match(markup, /0:14/)
})
