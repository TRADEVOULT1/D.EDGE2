# D.EDGE - Advanced Trading Intelligence

Next.js 15 trading intelligence dashboard configured as a **static export** for **GitHub Pages**, communicating directly with Deriv's HTTPS REST & WebSocket APIs from the browser.

## Deploying to GitHub Pages

1. **Push to GitHub**: Commit and push this repository to your GitHub repository (`main` or `master` branch).
2. **Enable GitHub Pages**:
   - Open your repository on GitHub and go to **Settings -> Pages**.
   - Under **Build and deployment -> Source**, select **GitHub Actions**.
3. **Automatic Deploy**:
   - The included workflow (`.github/workflows/deploy.yml`) automatically installs dependencies, detects your repository `basePath`, builds the static site into `./out`, adds `.nojekyll`, and publishes it to GitHub Pages.
4. **Optional Repository Variables** (**Settings -> Secrets and variables -> Actions -> Variables**):
   - `NEXT_PUBLIC_DERIV_APP_ID`: Custom Deriv App ID (uses built-in default if omitted).
   - `NEXT_PUBLIC_DERIV_REDIRECT_URI`: Custom OAuth callback URL (defaults to `<your-pages-url>/callback/`).
5. **Post-Deploy Checklist**:
   - **Firebase Authentication**: Add your GitHub Pages domain (e.g., `<username>.github.io`) to **Firebase Console -> Authentication -> Settings -> Authorized domains**.
   - **Login**: Use **PAT Login** or **API Token** directly from the browser.
