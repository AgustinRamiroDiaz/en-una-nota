/**
 * Authentication Context
 * Manages Spotify OAuth authentication state and token management
 */

import React, { createContext, useCallback, useContext, useMemo, useState, ReactNode } from 'react';
import { generateRandomString, generateCodeChallenge } from '../utils/pkce';
import { getAuthorizationUrl, exchangeCodeForToken, REQUIRED_SCOPES } from '../utils/spotify';

interface AuthContextValue {
  accessToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: () => Promise<void>;
  logout: () => void;
  handleCallback: (code: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
}

/** Reads the token of a previous visit, unless it can no longer be used. */
function readStoredToken(): string | null {
  // Don't clear anything in the middle of an OAuth callback: handleCallback deals with it
  if (new URLSearchParams(window.location.search).get('code')) return null;

  const token = localStorage.getItem('spotify_access_token');
  const expiresAt = localStorage.getItem('spotify_expires_at');
  if (!token || !expiresAt) return null;

  const scopesMatch = localStorage.getItem('spotify_scopes') === REQUIRED_SCOPES;
  if (Date.now() < parseInt(expiresAt, 10) && scopesMatch) return token;

  // Clear the token, but preserve the code verifier
  console.log('Token expired or scopes changed, clearing old token...');
  localStorage.removeItem('spotify_access_token');
  localStorage.removeItem('spotify_expires_at');
  localStorage.removeItem('spotify_scopes');
  return null;
}

export function AuthProvider({ children }: AuthProviderProps): React.ReactElement {
  const [accessToken, setAccessToken] = useState(readStoredToken);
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

      // Calculate token expiration time
      const expirationTime = Date.now() + (tokenData.expires_in * 1000);

      // Update state
      setAccessToken(tokenData.access_token);

      // Store token and scopes in localStorage for persistence
      localStorage.setItem('spotify_access_token', tokenData.access_token);
      localStorage.setItem('spotify_expires_at', expirationTime.toString());
      localStorage.setItem('spotify_scopes', REQUIRED_SCOPES);

      // Clean up code verifier from localStorage
      localStorage.removeItem('pkce_code_verifier');

      // Clean up URL (remove code parameter)
      window.history.replaceState({}, document.title, '/');
    } catch (error) {
      console.error('Authentication callback failed:', error);
      alert(`Authentication failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      // Don't call logout() here - it clears the code verifier
      // Just reset state and let user try again
      setAccessToken(null);
      // Clean up URL so user can try again
      window.history.replaceState({}, document.title, '/');
    } finally {
      setIsLoading(false);
    }
  }, [isLoading]);

  /**
   * Logs out the user and clears all stored data
   */
  const logout = useCallback((): void => {
    setAccessToken(null);
    localStorage.removeItem('spotify_access_token');
    localStorage.removeItem('spotify_expires_at');
    localStorage.removeItem('spotify_scopes');
    localStorage.removeItem('pkce_code_verifier');
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ accessToken, isAuthenticated: accessToken !== null, isLoading, login, logout, handleCallback }),
    [accessToken, isLoading, login, logout, handleCallback]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Hook to use the auth context
 */
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

