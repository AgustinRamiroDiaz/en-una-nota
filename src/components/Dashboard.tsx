/**
 * Dashboard Component
 * Music guessing game with Spotify playback controls
 */

import React, { useState, useEffect, useReducer, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useSpotifyPlayer } from '../hooks/useSpotifyPlayer';
import { useI18n } from '../i18n/I18nContext';
import { gameReducer, isFullyRevealed, newGame, retryDuration } from '../utils/game';
import { getUserProfile, searchPlaylists } from '../utils/spotify';
import { isTabAudioGateSupported } from '../utils/tabAudioGate';
import type { SpotifyUserProfile, PlaylistSearchResult } from '../types/spotify.d';

const EMPTY_SEARCH: { query: string; results: PlaylistSearchResult[] } = { query: '', results: [] };

function Dashboard(): React.ReactElement {
  const { getAccessToken, logout } = useAuth();
  const { t, locale, setLocale } = useI18n();
  const envDefaultDuration = Number(process.env.REACT_APP_DEFAULT_PREVIEW_DURATION) || 1000;
  
  // Load default preview duration from localStorage or use env variable
  const getInitialDefaultDuration = (): number => {
    const saved = localStorage.getItem('defaultPreviewDuration');
    return saved ? parseInt(saved, 10) : envDefaultDuration;
  };
  
  const [game, dispatch] = useReducer(gameReducer, undefined, () => newGame(getInitialDefaultDuration()));
  const { revealed, songNumber, durationMs, defaultDurationMs } = game;
  const [searchQuery, setSearchQuery] = useState('');
  const [search, setSearch] = useState(EMPTY_SEARCH);
  const canSearch = searchQuery.trim().length >= 3;
  const isSearching = canSearch && search.query !== searchQuery;
  const [playlistName, setPlaylistName] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<SpotifyUserProfile | null>(null);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const [showDefaultDuration, setShowDefaultDuration] = useState(false);
  const [exactTimingFailed, setExactTimingFailed] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const searchModalRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Initialize Spotify Player
  const {
    isReady,
    playerError,
    isPaused,
    currentTrack,
    position,
    duration,
    playerName,
    togglePlay,
    play,
    seek,
    playNextAndPause,
    replayAndPause,
    playPlaylist,
    isExactTiming,
    startExactTiming,
    stopExactTiming,
  } = useSpotifyPlayer(getAccessToken);

  // Fetch user profile on mount
  useEffect(() => {
    getAccessToken()
      .then(getUserProfile)
      .then(setUserProfile)
      .catch((error: unknown) => { console.error('Error fetching user profile:', error); });
  }, [getAccessToken]);

  // Close profile menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setIsProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => { document.removeEventListener('mousedown', handleClickOutside); };
  }, []);

  // Focus search input when modal opens
  useEffect(() => {
    if (isSearchModalOpen && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [isSearchModalOpen]);

  // Close search modal on Escape key
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsSearchModalOpen(false);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => { document.removeEventListener('keydown', handleEscape); };
  }, []);

  // Save default preview duration to localStorage
  useEffect(() => {
    localStorage.setItem('defaultPreviewDuration', defaultDurationMs.toString());
  }, [defaultDurationMs]);

  const songId = currentTrack?.uri; // local files have no id
  useEffect(() => {
    if (songId) dispatch({ type: 'songStarted', songId });
  }, [songId]);

  // Format milliseconds to mm:ss
  const formatTime = (ms: number): string => {
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  };

  // Reveal all and play
  const handleRevealAll = (): void => {
    dispatch({ type: 'allRevealed' });
    play();
  };

  const handleExactTiming = async (): Promise<void> => {
    if (isExactTiming) {
      stopExactTiming();
      return;
    }
    setExactTimingFailed(false);
    try {
      await startExactTiming(t('exactTimingWindow'));
    } catch (error) {
      // NotAllowedError: the user dismissed the share prompt
      if ((error as Error).name === 'NotAllowedError') return;
      console.error('Exact timing failed:', error);
      setExactTimingFailed(true);
    }
  };

  const changeSearchQuery = (query: string): void => {
    setSearchQuery(query);
    if (query.trim().length < 3) setSearch(EMPTY_SEARCH);
  };

  // Debounced auto-search when typing
  useEffect(() => {
    if (!canSearch) return;

    let isCurrent = true;
    const runSearch = async () => {
      const results = await getAccessToken().then((token) => searchPlaylists(token, searchQuery)).catch((error: unknown) => {
        console.error('Error searching playlists:', error);
        return [];
      });
      if (isCurrent) setSearch({ query: searchQuery, results });
    };
    const debounceTimer = setTimeout(() => { void runSearch(); }, 400);

    return () => {
      isCurrent = false;
      clearTimeout(debounceTimer);
    };
  }, [searchQuery, canSearch, getAccessToken]);

  // Handle playlist selection from search results
  const handleSelectPlaylist = async (playlist: PlaylistSearchResult): Promise<void> => {
    setPlaylistName(playlist.name);
    changeSearchQuery('');
    setIsSearchModalOpen(false);
    await playPlaylist(playlist.uri, defaultDurationMs);
  };

  // Slider fill for the custom range track, as a percentage of the slider's span
  const rangeFill = (value: number, min: number, max: number): React.CSSProperties =>
    ({ '--fill': `${((value - min) / (max - min || 1)) * 100}%` } as React.CSSProperties);

  return (
    <div className="dashboard">
      {/* Search Modal */}
      {isSearchModalOpen && (
        <div className="search-overlay" onClick={() => { setIsSearchModalOpen(false); }}>
          <div
            className="search-modal nb-card"
            ref={searchModalRef}
            onClick={(e) => { e.stopPropagation(); }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="search-modal-title"
          >
            <div className="search-modal-header">
              <h2 id="search-modal-title">{t('searchPlaylist')}</h2>
              <button
                type="button"
                className="nb-icon"
                onClick={() => { setIsSearchModalOpen(false); }}
                aria-label={t('close')}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="search-input-wrapper">
              <SearchIcon />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => { changeSearchQuery(e.target.value); }}
                placeholder={t('searchPlaceholder')}
                className="search-input"
              />
              {isSearching && <span className="search-loading" aria-label="Loading" />}
            </div>

            {searchQuery.trim().length > 0 && searchQuery.trim().length < 3 && (
              <p className="search-hint">{t('searchHint')}</p>
            )}

            {search.results.length > 0 && (
              <div className="search-results">
                {search.results.map((playlist) => (
                  <button
                    type="button"
                    key={playlist.id}
                    onClick={() => { void handleSelectPlaylist(playlist); }}
                    className="search-result"
                  >
                    {playlist.image ? (
                      <img src={playlist.image} alt="" className="search-result-image" />
                    ) : (
                      <span className="search-result-image placeholder" />
                    )}
                    <span className="search-result-info">
                      <span className="search-result-name">{playlist.name}</span>
                      <span className="search-result-meta">
                        {playlist.owner} · {playlist.trackCount} {t('songs')}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <header className="topbar">
        <div className="topbar-titles">
          <h1 className="brand">{t('appName')}</h1>
          {playerName && (
            <p className="topbar-sub">
              {playlistName ? (
                <>
                  <b>{playlistName}</b> {t('playingOn')} {playerName}
                </>
              ) : (
                playerName
              )}
            </p>
          )}
        </div>
        <div className="topbar-actions">
          {isReady && (
            <button
              type="button"
              className="nb-icon"
              onClick={() => { setIsSearchModalOpen(true); }}
              aria-label={t('searchPlaylist')}
            >
              <SearchIcon />
            </button>
          )}

          <div className="profile-menu" ref={profileMenuRef}>
            <button
              type="button"
              className="nb-icon nb-icon--yellow profile-button"
              onClick={() => { setIsProfileMenuOpen(!isProfileMenuOpen); }}
              aria-label="User menu"
              aria-expanded={isProfileMenuOpen}
            >
              {userProfile?.images?.[0]?.url ? (
                <img
                  src={userProfile.images[0].url}
                  alt={userProfile.display_name ?? 'User'}
                  className="profile-avatar"
                />
              ) : (
                <span className="profile-initial">
                  {userProfile?.display_name?.[0]?.toUpperCase() ?? '?'}
                </span>
              )}
            </button>
            {isProfileMenuOpen && (
              <div className="profile-dropdown nb-card">
                {userProfile && (
                  <div className="profile-info">
                    <span className="profile-name">{userProfile.display_name}</span>
                    <span className="profile-email">{userProfile.email}</span>
                  </div>
                )}
                <div className="lang-switch" role="group" aria-label="Language">
                  <button
                    type="button"
                    className={`lang-btn ${locale === 'es' ? 'active' : ''}`}
                    onClick={() => { setLocale('es'); }}
                    aria-pressed={locale === 'es'}
                  >
                    ES
                  </button>
                  <button
                    type="button"
                    className={`lang-btn ${locale === 'en' ? 'active' : ''}`}
                    onClick={() => { setLocale('en'); }}
                    aria-pressed={locale === 'en'}
                  >
                    EN
                  </button>
                </div>
                <button type="button" className="nb-btn logout-button" onClick={logout}>
                  {t('logout')}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {!isReady && (
        <div className="status-card nb-card" role={playerError ? 'alert' : undefined}>
          {!playerError && <span className="status-dot" />}
          {t(playerError ?? 'initializing')}
        </div>
      )}

      {isReady && isTabAudioGateSupported() && (
        <section className="exact-timing nb-card">
          <p role={exactTimingFailed ? 'alert' : undefined}>
            {t(exactTimingFailed ? 'exactTimingFailed' : 'exactTimingHint')}
          </p>
          <button
            type="button"
            className={`nb-btn ${isExactTiming ? 'nb-btn--green' : ''}`}
            onClick={() => { void handleExactTiming(); }}
            aria-pressed={isExactTiming}
          >
            {t('exactTiming')}
          </button>
        </section>
      )}

      {isReady && !isTabAudioGateSupported() && (
        <section className="exact-timing nb-card">
          <p>{t('exactTimingUnsupported')}</p>
        </section>
      )}

      {isReady && !currentTrack && (
        <section className="empty-card nb-card">
          <h2>{t('emptyTitle')}</h2>
          <p>{t('emptyBody')}</p>
          <button type="button" className="nb-btn nb-btn--yellow" onClick={() => { setIsSearchModalOpen(true); }}>
            <SearchIcon />
            {t('searchPlaylist')}
          </button>
        </section>
      )}

      {/* Stage: song number, hidden cover, and the two answers */}
      {currentTrack && (
        <section className="stage">
          <div className="round" aria-label={`${t('song')} ${songNumber}`}>
            <span className="round-label">{t('song')}</span>
            <span className="round-num">{songNumber}</span>
          </div>

          <button
            type="button"
            className={`cover ${revealed.album ? 'is-shown' : 'is-hidden'}`}
            onClick={() => { dispatch({ type: 'revealed', part: 'album' }); }}
            disabled={revealed.album}
            aria-label={revealed.album ? currentTrack.album.name : `${t('reveal')} ${t('album')}`}
          >
            {revealed.album && currentTrack.album.images[0] ? (
              <img src={currentTrack.album.images[0].url} alt="" className="cover-image" />
            ) : (
              <>
                <span className="cover-q">?</span>
                <span className="cover-hint">
                  {revealed.album ? currentTrack.album.name : t('album')}
                </span>
              </>
            )}
          </button>

          <div className="answers">
            <button
              type="button"
              className={`answer ${revealed.title ? 'is-shown' : 'is-hidden'}`}
              onClick={() => { dispatch({ type: 'revealed', part: 'title' }); }}
              disabled={revealed.title}
            >
              <span className="answer-key">{t('song')}</span>
              <span className="answer-value">
                {revealed.title ? currentTrack.name : t('tapToReveal')}
              </span>
            </button>
            <button
              type="button"
              className={`answer ${revealed.artist ? 'is-shown' : 'is-hidden'}`}
              onClick={() => { dispatch({ type: 'revealed', part: 'artist' }); }}
              disabled={revealed.artist}
            >
              <span className="answer-key">{t('artist')}</span>
              <span className="answer-value">
                {revealed.artist
                  ? currentTrack.artists.map((artist) => artist.name).join(', ')
                  : t('tapToReveal')}
              </span>
            </button>
          </div>

          <div className="seek">
            <span className="seek-time">{formatTime(position)}</span>
            <input
              type="range"
              min="0"
              max={duration || 100}
              value={position}
              onChange={(e) => { seek(Number(e.target.value)); }}
              className="nb-range nb-range--thin"
              style={rangeFill(position, 0, duration || 100)}
              aria-label="Seek"
            />
            <span className="seek-time">{formatTime(duration)}</span>
          </div>
        </section>
      )}

      {/* Deck: snippet length, retry, and transport */}
      {currentTrack && (
        <section className="deck">
          <div className="snippet-card nb-card">
            <div className="snippet-head">
              <label htmlFor="current-duration-slider">{t('preview')}</label>
              <output htmlFor="current-duration-slider" className="snippet-value">
                {(durationMs / 1000).toFixed(1)}s
              </output>
            </div>
            <div className="snippet-row">
              <input
                id="current-duration-slider"
                type="range"
                min="100"
                max="5000"
                step="100"
                value={durationMs}
                onChange={(e) => { dispatch({ type: 'durationSet', durationMs: Number(e.target.value) }); }}
                className="nb-range"
                style={rangeFill(durationMs, 100, 5000)}
              />
              <button
                type="button"
                className={`nb-icon nb-icon--small ${showDefaultDuration ? 'nb-icon--yellow' : ''}`}
                onClick={() => { setShowDefaultDuration(!showDefaultDuration); }}
                aria-label={t('defaultSettings')}
                aria-expanded={showDefaultDuration}
              >
                <GearIcon />
              </button>
            </div>

            {showDefaultDuration && (
              <div className="snippet-default">
                <div className="snippet-head">
                  <label htmlFor="default-duration-slider">{t('default')}</label>
                  <output htmlFor="default-duration-slider" className="snippet-value small">
                    {(defaultDurationMs / 1000).toFixed(1)}s
                  </output>
                </div>
                <input
                  id="default-duration-slider"
                  type="range"
                  min="100"
                  max="5000"
                  step="100"
                  value={defaultDurationMs}
                  onChange={(e) => { dispatch({ type: 'defaultDurationSet', durationMs: Number(e.target.value) }); }}
                  className="nb-range"
                  style={rangeFill(defaultDurationMs, 100, 5000)}
                />
              </div>
            )}
          </div>

          <div className="retry" role="group" aria-label={t('retry')}>
            {[0, 20, 50, 100].map((percent) => (
              <button
                type="button"
                key={percent}
                className={`nb-btn ${percent === 0 ? 'nb-btn--green' : ''}`}
                onClick={() => {
                  const longer = retryDuration(game, percent);
                  dispatch({ type: 'durationSet', durationMs: longer });
                  replayAndPause(longer);
                }}
              >
                {percent === 0 ? t('replay') : `+${percent}%`}
              </button>
            ))}
          </div>

          <div className="transport">
            <button
              type="button"
              onClick={handleRevealAll}
              className="nb-btn"
              disabled={isFullyRevealed(game)}
            >
              {t('revealAll')}
            </button>
            <button
              type="button"
              onClick={togglePlay}
              className="nb-btn nb-btn--yellow play-button"
              aria-label={isPaused ? t('play') : t('pause')}
            >
              {isPaused ? <PlayIcon /> : <PauseIcon />}
            </button>
            <button
              type="button"
              onClick={() => { playNextAndPause(defaultDurationMs); }}
              className="nb-btn nb-btn--blue"
            >
              {t('next')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function SearchIcon(): React.ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function CloseIcon(): React.ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function GearIcon(): React.ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function PlayIcon(): React.ReactElement {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 4.5v15l13-7.5z" />
    </svg>
  );
}

function PauseIcon(): React.ReactElement {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 4.5h4.5v15H6zM13.5 4.5H18v15h-4.5z" />
    </svg>
  );
}

export default Dashboard;
