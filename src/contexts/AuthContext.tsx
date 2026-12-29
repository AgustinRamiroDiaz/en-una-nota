/**
 * Authentication Context
 * Manages Spotify OAuth authentication state and token management
 */

import React, { createContext, useCallback, useEffect, useMemo, useState, ReactNode, use } from 'react';
import { generateRandomString, generateCodeChallenge } from '../utils/pkce';
import { getAuthorizationUrl, exchangeCodeForToken, refreshAccessToken, REQUIRED_SCOPES, SessionExpiredError, TokenResponse } from '../utils/spotify';

interface AuthContextValue {
  isAuthenticated: boolean;
  isLoading: boolean;
  login: () => Promise<void>;
  logout: () => void;
  handleCallback: (code: string) => Promise<void>;
  /** Renews the token if it expired. Logs out, and rejects, if it can't be renewed. */
  getAccessToken: () => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
}

// Renew this long before the token expires, so that it is still valid when it reaches Spotify.
const EXPIRY_MARGIN_MS = 60_000;
// Changes on every login, and not when the token is renewed.
const SESSION_ID_KEY = 'spotify_session_id';

function saveSession(token: TokenResponse): void {
  localStorage.setItem('spotify_access_token', token.access_token);
  localStorage.setItem('spotify_expires_at', String(Date.now() + token.expires_in * 1000));
  localStorage.setItem('spotify_scopes', REQUIRED_SCOPES);
  // Spotify leaves it out when the previous one stays valid
  if (token.refresh_token) localStorage.setItem('spotify_refresh_token', token.refresh_token);
}

function clearSession(): void {
  localStorage.removeItem('spotify_access_token');
  localStorage.removeItem('spotify_expires_at');
  localStorage.removeItem('spotify_scopes');
  localStorage.removeItem('spotify_refresh_token');
  localStorage.removeItem(SESSION_ID_KEY);
}

function readValidToken(): string | null {
  const isValid = Date.now() < Number(localStorage.getItem('spotify_expires_at')) - EXPIRY_MARGIN_MS;
  return isValid ? localStorage.getItem('spotify_access_token') : null;
}

/** Whether a previous visit left a session that is valid or can be renewed. */
function hasStoredSession(): boolean {
  // Don't clear anything in the middle of an OAuth callback: handleCallback deals with it
  if (new URLSearchParams(window.location.search).get('code')) return false;

  const scopesMatch = localStorage.getItem('spotify_scopes') === REQUIRED_SCOPES;
  if (scopesMatch && (readValidToken() ?? localStorage.getItem('spotify_refresh_token'))) return true;

  clearSession();
  return false;
}

/** Throws SessionExpiredError, and clears the session, if it is over. */
async function renewToken(): Promise<string> {
  // Another tab may have renewed it while this one waited for its turn
  const validToken = readValidToken();
  if (validToken !== null) return validToken;

  const refreshToken = localStorage.getItem('spotify_refresh_token');
  // A login or logout during the request replaces the session, which must be left alone
  const isSameSession = () => localStorage.getItem('spotify_refresh_token') === refreshToken;
  try {
    if (!refreshToken) throw new SessionExpiredError();
    const renewed = await refreshAccessToken(refreshToken);
    if (isSameSession()) saveSession(renewed);
  } catch (error) {
    if (!(error instanceof SessionExpiredError)) throw error;
    if (isSameSession()) clearSession();
  }
  const token = readValidToken();
  if (token === null) throw new SessionExpiredError();
  return token;
}

export function AuthProvider({ children }: AuthProviderProps): React.ReactElement {
  const [isAuthenticated, setIsAuthenticated] = useState(hasStoredSession);
  const [isLoading, setIsLoading] = useState(false);

  /**
   * Initiates the Spotify login flow with PKCE
   */
  const login = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    try {
      // Generate PKCE code verifier and challenge
      const codeVerifier = generateRandomString(128);
      const codeChallenge = await generateCodeChallenge(codeVerifier);

      // Store code verifier for later use in callback (using localStorage for reliability)
      localStorage.setItem('pkce_code_verifier', codeVerifier);

      // Redirect to Spotify authorization
      const authUrl = getAuthorizationUrl(codeChallenge);
      window.location.href = authUrl;
    } catch (error) {
      console.error('Login failed:', error);
      setIsLoading(false);
    }
  }, []);

  /**
   * Handles the OAuth callback and exchanges code for token
   */
  const handleCallback = useCallback(async (code: string): Promise<void> => {
    // Prevent double-handling
    if (isLoading) {
      console.log('Already handling callback, skipping...');
      return;
    }

    setIsLoading(true);

    try {
      // Retrieve the code verifier from localStorage
      const codeVerifier = localStorage.getItem('pkce_code_verifier');

      if (!codeVerifier) {
        throw new Error('Code verifier not found. Please try logging in again.');
      }

      // Exchange authorization code for access token
      const tokenData = await exchangeCodeForToken(code, codeVerifier);

      saveSession(tokenData);
      localStorage.setItem(SESSION_ID_KEY, crypto.randomUUID());
      setIsAuthenticated(true);

      // Clean up code verifier from localStorage
      localStorage.removeItem('pkce_code_verifier');

      // Clean up URL (remove code parameter)
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch (error) {
      console.error('Authentication callback failed:', error);
      alert(`Authentication failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      // Don't call logout() here - it clears the code verifier
      // Just reset state and let user try again
      setIsAuthenticated(false);
      // Clean up URL so user can try again
      window.history.replaceState({}, document.title, window.location.pathname);
    } finally {
      setIsLoading(false);
    }
  }, [isLoading]);

  /**
   * Logs out the user and clears all stored data
   */
  const logout = useCallback((): void => {
    setIsAuthenticated(false);
    clearSession();
    localStorage.removeItem('pkce_code_verifier');
  }, []);

  const getAccessToken = useCallback(async (): Promise<string> => {
    // Spotify replaces the refresh token on use, so only one caller, in any tab, may renew at a time
    try {
      return readValidToken() ?? (await navigator.locks.request('spotify-token', renewToken));
    } catch (error) {
      if (error instanceof SessionExpiredError) setIsAuthenticated(false);
      throw error;
    }
  }, []);

  // The player and profile on screen belong to the session this tab started with
  useEffect(() => {
    if (!isAuthenticated) return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === SESSION_ID_KEY) window.location.reload();
    };
    window.addEventListener('storage', handleStorage);
    return () => { window.removeEventListener('storage', handleStorage); };
  }, [isAuthenticated]);

  const value = useMemo<AuthContextValue>(
    () => ({ isAuthenticated, isLoading, login, logout, handleCallback, getAccessToken }),
    [isAuthenticated, isLoading, login, logout, handleCallback, getAccessToken]
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

/**
 * Hook to use the auth context
 */
export function useAuth(): AuthContextValue {
  const context = use(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

