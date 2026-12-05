import assert from 'node:assert/strict'
import test from 'node:test'

import { videoQuestionConversationReducer } from '../src/lib/videoQuestionConversation.js'

test('changing videos resets the in-memory question conversation', () => {
  const previous = {
    videoId: 'video-a',
    exchanges: [{ requestId: 1, videoId: 'video-a', question: 'First question', answer: 'First answer' }],
  }

  const next = videoQuestionConversationReducer(previous, { type: 'video-changed', videoId: 'video-b' })

  assert.deepEqual(next, { videoId: 'video-b', exchanges: [] })
})

test('question exchanges cannot be updated after their video changes', () => {
  const previous = { videoId: 'video-b', exchanges: [] }
  const next = videoQuestionConversationReducer(previous, {
    type: 'update',
    videoId: 'video-a',
    requestId: 1,
    changes: { answer: 'Stale answer' },
  })

  assert.equal(next, previous)
})
