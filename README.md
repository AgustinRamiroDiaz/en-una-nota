# En Una Nota

En Una Nota is a React music guessing game. Pick a Spotify playlist, listen to the music that plays, and try to guess the song before the answer is revealed.

Play now at https://agustinramirodiaz.github.io/en-una-nota/!

## Features

- 🎵 Load any Spotify playlist by URL
- 🎮 Guess the song based on the music from the selected playlist
- ▶️ Full-length playback (not just 30-second previews)
- ▶️ Play/pause controls for each round
- ⏱️ Exact timing mode (desktop Chrome): snippets are cut to the exact length by routing the tab's own audio through a small sound window
- 🔐 Secure OAuth 2.0 authentication with PKCE
- 📱 Responsive design for mobile and desktop
- 🎨 Neobrutalist "Neo Pop" UI

## Requirements

- **Spotify Premium Account** (required for full playback)
- Node.js and [pnpm](https://pnpm.io/installation) installed
- Spotify Developer App credentials

## Setup

### 1. Spotify Developer Account Setup

1. Go to [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
2. Log in with your Spotify account
3. Click "Create an App"
4. Fill in the app name and description
5. Add the following Redirect URI in app settings (Spotify rejects `localhost`):
   ```
   http://127.0.0.1:3000
   ```
6. Copy your **Client ID**

### 2. Environment Configuration

1. Create a `.env` file in the project root:
   ```bash
   cp .env.example .env
   ```

2. Add your Spotify Client ID to `.env`:
   ```
   REACT_APP_SPOTIFY_CLIENT_ID=your_client_id_here
   REACT_APP_REDIRECT_URI=http://127.0.0.1:3000
   HOST=127.0.0.1
   ```

### 3. Install Dependencies

```bash
pnpm install
```

### 4. Run the App

```bash
pnpm start
```

The app will open at [http://127.0.0.1:3000](http://127.0.0.1:3000)

## How to Use

1. **Login**: Click "Login with Spotify" and authorize the app
2. **Choose the Playlist**:
   - Open Spotify (web or app)
   - Navigate to any playlist
   - Click Share → Copy link to playlist
3. **Load Playlist**: Paste the URL and click "Load Playlist"
4. **Start Playing**: Listen to the music selected from the playlist
5. **Guess the Song**: Use what you hear to identify the correct track

## Supported URL Formats

- `https://open.spotify.com/playlist/{playlist_id}`
- `https://open.spotify.com/playlist/{playlist_id}?si=...`
- `spotify:playlist:{playlist_id}`

## API Scopes Used

- `user-top-read` - Read top tracks
- `playlist-read-private` - Read private playlists
- `playlist-read-collaborative` - Read collaborative playlists
- `streaming` - Control playback (Premium required)
- `user-read-playback-state` - Read playback state
- `user-modify-playback-state` - Modify playback state

## Technology Stack

- React 19
- Spotify Web API
- Spotify Web Playback SDK (for Premium playback)
- OAuth 2.0 with PKCE
- HTML5 Audio API (fallback for previews)

## Important Notes

- **Spotify Premium is required** for full-length playback
- Free accounts will only get 30-second previews (if available)
- Not all tracks have preview URLs available
- Preview availability varies by region and licensing

## Troubleshooting

### Authentication Issues

If you get "Code verifier not found" error:
1. Clear browser localStorage
2. Refresh the page
3. Try logging in again

### Playlist Not Loading

- Ensure the playlist URL is correct
- Check that the playlist is public or you have access
- Verify your access token hasn't expired (logout and login again)

## Development

This project was bootstrapped with [Create React App](https://github.com/facebook/create-react-app).

### Available Scripts

- `pnpm start` - Run development server
- `pnpm test` - Run tests
- `pnpm test:e2e` - Run Playwright end-to-end tests (first run `pnpm exec playwright install chromium`)
- `pnpm build` - Build for production
- `pnpm eject` - Eject from Create React App (irreversible)

## License

MIT

## Contributing

Feel free to submit issues and pull requests!
