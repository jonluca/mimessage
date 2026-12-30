# MiMessage

[Download MiMessage for Apple Silicon or Intel](https://github.com/jonluca/mimessage/releases). It reads a local copy of your Messages history so you can search, export, and explore conversations. It cannot send iMessages.

![MiMessage conversation viewer](readme-assets/img.png?raw=true)

## Using MiMessage

- Grant Full Disk Access to import `~/Library/Messages/chat.db`. Contacts access is optional and lets MiMessage show names and photos.
- Use **File → Load New Messages** to refresh the snapshot or **File → Load Custom chat.db…** to import another database. Missing messages or media may still be downloading in Messages. Refresh once they’re available on this Mac.
- Search across conversations in the sidebar. For a single conversation, open its details and choose **Edit → Search Conversation…**. Select **Regex** to match a regular expression.
- Choose **Edit → Export Conversation…** in conversation details to save text, CSV, or JSON. CSV includes timestamps in ISO 8601 format. You can also copy attachments or include the full message records in JSON.
- Open **File → iMessage Wrapped…** to explore activity by year and conversation.

![iMessage Wrapped](readme-assets/wrapped.png?raw=true)

## Optional AI features

Ordinary search, exports, and Wrapped run locally. Semantic search and AI replies use your OpenAI API key and can incur charges.

- Creating the semantic index sends eligible message text to OpenAI. MiMessage stores the embeddings locally and sends uncached semantic queries to OpenAI. You can review estimates in **Settings → General → Set Up…** before starting.
- AI replies send your prompt, relevant conversation history, and persona instructions to OpenAI. Replies appear only in MiMessage.

## Developing

Use the Node.js version in [`.nvmrc`](.nvmrc) and Yarn Classic on macOS. Building the Liquid Glass module requires Xcode with the macOS 26 SDK or newer. To import the system database in development, grant Full Disk Access to the terminal or IDE launching the app.

```bash
git clone git@github.com:jonluca/mimessage.git
cd mimessage
nvm use
yarn install --frozen-lockfile
yarn dev
```

Use `yarn dev:workers` to exercise the production database workers. `yarn gen-types` reads the imported snapshot, falling back to the system database, and updates the declarations in `_generated`. It also reads the embeddings database when available.

### Verification

```bash
yarn format:check && yarn lint && yarn typecheck
yarn test:messages && yarn test:wrapped && yarn test:snapshots
yarn test:export && yarn test:renderer && yarn test:performance
yarn test:semantic --benchmark
yarn test:signing && yarn test:liquid-glass
yarn build
```

The fixtures use synthetic data and make no embedding requests. Benchmarks check result equivalence and report machine-dependent timings. Use `yarn lint:staged` to fix only staged files.

## Release automation

Run the GitHub Actions `CI` workflow manually to build, sign, notarize, staple, and verify both architectures without publishing. Prerelease tags must match `v<package.json version>` exactly.

The release job uses these repository secrets.

| Secret             | Value                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| `APPLE_API_KEY_P8` | App Store Connect API private key contents                                           |
| `APPLE_API_KEY_ID` | App Store Connect API key ID                                                         |
| `APPLE_API_ISSUER` | App Store Connect issuer ID                                                          |
| `CSC_LINK`         | Base64 PKCS#12 archive with the Developer ID Application certificate and private key |
| `CSC_KEY_PASSWORD` | Password for the PKCS#12 archive                                                     |

The API key replaces the legacy `APPLE_ID` and `APPLE_ID_PASSWORD` credentials. Installation applies the [temporary keychain password fix](https://github.com/electron-userland/electron-builder/pull/10172) to Electron Builder 26.15.3. `yarn test:signing` checks that keychain operations and certificate imports use their respective passwords. Remove the patch when upgrading to a release that includes the fix.

## Credits

- [imessage-exporter](https://github.com/ReagentX/imessage-exporter) helped document the database schema.
- [BlueBubbles](https://github.com/BlueBubblesApp/bluebubbles-app) helped identify Messages types and enums.
- [Early ChatGPT suggestions](readme-assets/chatgpt.png?raw=true) inspired several Wrapped statistics.
