export function normalizeRecommendationResponse(response, currentVideoId = null) {
  const data = response?.data?.data
  if (!Array.isArray(data)) return []

  const seen = new Set()
  const videos = []
  for (const video of data) {
    if (
      !video ||
      typeof video._id !== 'string' ||
      !video._id.trim() ||
      video._id === currentVideoId ||
      typeof video.title !== 'string' ||
      !video.title.trim() ||
      seen.has(video._id)
    ) continue

    seen.add(video._id)
    videos.push({
      ...video,
      uploadedAt: video.createdAt || video.uploadedAt,
    })
  }
  return videos
}

export async function fetchVideoRecommendations(apiClient, {
  videoId,
  limit = 8,
  isCurrent = () => true,
} = {}) {
  const params = { limit }
  if (videoId) params.videoId = videoId

  const response = await apiClient.get('/recommendations', { params })
  if (!isCurrent()) return null
  return normalizeRecommendationResponse(response, videoId || null)
}
