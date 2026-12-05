export function videoQuestionConversationReducer(state, action) {
  if (action.type === 'video-changed') {
    return state.videoId === action.videoId
      ? state
      : { videoId: action.videoId, exchanges: [] }
  }

  if (action.type === 'add') {
    const exchanges = state.videoId === action.videoId ? state.exchanges : []
    return { videoId: action.videoId, exchanges: [...exchanges, action.exchange] }
  }

  if (action.type === 'update') {
    if (state.videoId !== action.videoId) return state
    return {
      ...state,
      exchanges: state.exchanges.map((exchange) => (
        exchange.requestId === action.requestId
          ? { ...exchange, ...action.changes }
          : exchange
      )),
    }
  }

  return state
}
