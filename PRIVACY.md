# SnakeCity Privacy Policy

Effective date: 18 December 2026

SnakeCity is a game, multiplayer arena, browser workspace, and study-material reader operated from this repository. This policy describes the default web and Android behavior. A deployment operator must publish its legal name, jurisdiction, and support contact alongside this policy before accepting public users.

## Information stored locally

The game stores progression, settings, bookmarks, browsing/search history, offline cache entries, reader preferences, and optional local vault ciphertext in the browser or app device. Local vault records are encrypted with a user-supplied master password using PBKDF2 and AES-GCM. SnakeCity does not receive the master password and cannot recover a locked vault.

## Information sent to services

- If Google Sign-In and the global ranking feature are enabled, Firebase receives the account identifier and the ranking fields explicitly submitted by the authenticated user. These records support leaderboard display, comparison, and deletion requests.
- The server proxy receives the destination URL and the request metadata needed to retrieve a page. It is a convenience proxy, not a VPN or anonymity service. Operators should retain only the minimum access logs needed for abuse prevention and operations.
- If Gemini is configured, prompts and limited gameplay context are sent to Google through the Gemini API when a user requests a generated compliment or taunt. Do not configure the API unless your deployment has reviewed Google's applicable terms and retention settings.
- Study materials are sent to ChatGPT, Gemini, or Copilot only after the user explicitly chooses an AI handoff. The handoff is made to the selected third-party site or extension; SnakeCity does not promise those providers will retain nothing.
- Multiplayer room chat, gameplay events, Anki sync data, and shared file chunks are relayed through the arena server to current room participants. They are not end-to-end encrypted by SnakeCity. Do not share passwords, financial information, or confidential documents in rooms.

## Retention and deletion

Local records can be cleared from the browser/app settings or by clearing site data. An arena process keeps active rooms in memory and loses them on restart; operators should configure short-lived operational logs and a documented backup/retention schedule for any Firebase data. Authenticated ranking users can use the ranking deletion control. For other server-side deletion requests, contact the deployment operator through the support channel listed on its public website or repository.

## Security and third parties

SnakeCity uses Firebase, Google Sign-In, Gemini when configured, the selected AI websites, and the hosting provider chosen by the deployment operator. The proxy blocks private destinations and applies request limits, but no browser proxy can guarantee anonymity or protect a compromised third-party site. Operators must deploy HTTPS/WSS, restrict allowed origins, protect secrets, and keep dependencies updated.

## Children and changes

The operator must set an age requirement and moderation process appropriate to its jurisdiction before public multiplayer launch. This policy may be updated when data flows or providers change; the effective date above will be revised with material changes.

## Contact

For the repository-managed project, use the public issue tracker at https://github.com/BayazidHabibSiddikee/Snake-City/issues. A hosted commercial deployment must replace that link with its legal operator and privacy contact before launch.
