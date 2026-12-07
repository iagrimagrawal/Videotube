import { logSafeError } from '../lib/safeLog'
import { useState, useEffect } from 'react'
import Navbar from '../components/Navbar'
import Sidebar from '../components/Sidebar'
import VideoCard from '../components/VideoCard'
import { useAuth } from '../hooks/useAuth'
import apiClient from '../lib/api'
import { fetchVideoRecommendations } from '../lib/videoRecommendations'
import './Home.css'

const HOME_VIDEO_LIMIT = 12
const isDisplayableVideo = (video) => (
  Boolean(video && typeof video._id === 'string' && video._id.trim() &&
    typeof video.title === 'string' && video.title.trim())
)

export default function Home() {
  const { user } = useAuth()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [videos, setVideos] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState(null)
  const [filter, setFilter] = useState('all')
  const [recommendations, setRecommendations] = useState([])
  const [isLoadingRecommendations, setIsLoadingRecommendations] = useState(false)
  const [recommendationsError, setRecommendationsError] = useState('')
  const [recommendationsRetry, setRecommendationsRetry] = useState(0)

  useEffect(() => {
    // Close sidebar on desktop
    const handleResize = () => {
      if (window.innerWidth > 768) {
        setSidebarOpen(false)
      } else {
        setSidebarCollapsed(false)
      }
    }

    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  useEffect(() => {
    fetchVideos()
  }, [filter])

  useEffect(() => {
    let isCurrent = true

    if (!user) {
      setRecommendations([])
      setRecommendationsError('')
      setIsLoadingRecommendations(false)
      return () => { isCurrent = false }
    }

    const fetchRecommendations = async () => {
      setIsLoadingRecommendations(true)
      setRecommendationsError('')
      try {
        const result = await fetchVideoRecommendations(apiClient, { limit: 8, isCurrent: () => isCurrent })
        if (!isCurrent || result === null) return
        setRecommendations(result)
      } catch (requestError) {
        if (!isCurrent) return
        setRecommendations([])
        setRecommendationsError(
          requestError.response?.status === 401
            ? 'Sign in to see recommendations selected for you.'
            : 'Recommendations could not be loaded right now.'
        )
      } finally {
        if (isCurrent) setIsLoadingRecommendations(false)
      }
    }

    fetchRecommendations()
    return () => { isCurrent = false }
  }, [user?._id, recommendationsRetry])

  const fetchVideos = async () => {
    setIsLoading(true)
    setError(null)
    try {
      const response = await apiClient.get('/videos', {
        params: {
          limit: HOME_VIDEO_LIMIT,
          sortBy: filter === 'trending' ? 'views' : 'createdAt',
          sortType: 'desc',
        },
      })

      const uploadedVideos = normalizeUploadedVideos(response.data.data)

      setVideos(uploadedVideos)
    } catch (err) {
      logSafeError('Error fetching videos:', err)
      setVideos([])
      setError(
        err.code === 'ERR_NETWORK'
          ? 'Backend server is not running or cannot be reached.'
          : err.response?.data?.message || 'Unable to load videos right now.'
      )
    } finally {
      setIsLoading(false)
    }
  }

  const normalizeUploadedVideos = (data) => {
    const sourceVideos = Array.isArray(data) ? data : data?.videos || data?.docs || []

    return sourceVideos
      .filter(isDisplayableVideo)
      .sort((a, b) => {
        const firstDate = new Date(a.createdAt || a.uploadedAt || 0).getTime()
        const secondDate = new Date(b.createdAt || b.uploadedAt || 0).getTime()
        return secondDate - firstDate
      })
      .map((video) => ({
        ...video,
        uploadedAt: video.createdAt || video.uploadedAt,
      }))
  }

  const recommendationIds = new Set(recommendations.map((video) => video._id))
  const visibleVideos = videos.filter((video) => !recommendationIds.has(video._id))

  const filters = ['all', 'trending', 'new', 'subscriptions']

  const handleToggleSidebar = () => {
    if (window.innerWidth <= 768) {
      setSidebarOpen((current) => !current)
      return
    }

    setSidebarCollapsed((current) => !current)
  }

  return (
    <div className="home-container">
      <Navbar
        onToggleSidebar={handleToggleSidebar}
        sidebarOpen={window.innerWidth <= 768 ? sidebarOpen : !sidebarCollapsed}
      />

      <div className="home-layout">
        <Sidebar
          isOpen={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          collapsed={sidebarCollapsed}
        />

        <main className={`home-main ${sidebarCollapsed ? 'home-main-collapsed' : ''}`}>
          {/* Filter Section */}
          <div className="filter-section">
            <div className="filter-buttons">
              {filters.map((f) => (
                <button
                  key={f}
                  className={`filter-btn ${filter === f ? 'active' : ''}`}
                  onClick={() => setFilter(f)}
                >
                  {f.charAt(0).toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <section className="recommendations-section" aria-labelledby="recommendations-title">
            <div className="recommendations-heading">
              <h1 id="recommendations-title">Recommended for You</h1>
            </div>
            {!user ? (
              <p className="recommendations-state">Sign in to see videos selected for you.</p>
            ) : isLoading || isLoadingRecommendations ? (
              <p className="recommendations-state" role="status">Loading recommendations...</p>
            ) : recommendationsError ? (
              <div className="recommendations-state recommendations-error" role="status">
                <span>{recommendationsError}</span>
                <button type="button" onClick={() => setRecommendationsRetry((value) => value + 1)}>
                  Retry
                </button>
              </div>
            ) : recommendations.length === 0 ? (
              <p className="recommendations-state">No recommendations available yet.</p>
            ) : (
              <div className="videos-grid recommendations-grid">
                {recommendations.map((video) => <VideoCard key={video._id} video={video} />)}
              </div>
            )}
          </section>

          {/* Videos Grid */}
          <div className="videos-grid">
            {isLoading ? (
              // Skeleton loaders
              Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="video-card-skeleton">
                  <div className="skeleton-thumbnail"></div>
                  <div className="skeleton-content">
                    <div className="skeleton-title"></div>
                    <div className="skeleton-channel"></div>
                    <div className="skeleton-meta"></div>
                  </div>
                </div>
              ))
            ) : error ? (
              <div className="error-container">
                <div className="error-icon">⚠️</div>
                <h2>Unable to load videos</h2>
                <p>{error}</p>
                <button onClick={fetchVideos} className="retry-btn">
                  Retry
                </button>
              </div>
            ) : visibleVideos.length === 0 ? (
              <div className="empty-container">
                <div className="empty-icon">🎬</div>
                <h2>{videos.length > 0 ? 'All videos are shown above' : 'No videos found'}</h2>
                {videos.length === 0 && <p>Try adjusting your search or filter</p>}
              </div>
            ) : (
              visibleVideos.map((video) => <VideoCard key={video._id} video={video} />)
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
