# Firebase for accounts

Security rules and emulator settings for accounts and saved drawings (`excalidraw-app/accounts`). Collaboration uses another Firebase project, see `firebase-project`.

## Setting up the project

1. In the [Firebase console](https://console.firebase.google.com), create a project.
2. **Authentication → Sign-in method**: turn on Google.
3. **Authentication → Settings → Authorized domains**: add the site's domain.
4. **Firestore Database**: create a database in production mode.
5. **Firestore Database → Rules**: paste `firestore.rules` and publish. Do this again whenever the file changes.
6. **Project settings → Your apps**: add a web app. Set its config, as JSON on one line, as `VITE_APP_ACCOUNTS_FIREBASE_CONFIG` where the site is built. Without it, accounts are off.

## Testing

With the [Firebase CLI](https://firebase.google.com/docs/cli) and Java installed, from the root of the repository:

```bash
firebase emulators:exec --config firebase-accounts/firebase.json --project demo-excalidraw "pnpm vitest run excalidraw-app/tests/accounts"
```

`e2e.mjs` tests the pages in a browser, see the comment at its top.
