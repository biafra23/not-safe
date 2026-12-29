# Smart Links

The app uses Smart Links to collect signatures in the name of decentralization, without relying on backend proposal services or external APIs.

- A Smart Link is a URL with the Safe (`safe=...`) and an encoded transaction payload (`tx=...`).
- It is expected that signers share these links with other owners through Telegram, Discord, email, or similar channels.
- Each signer opens the link, reviews/signs, and re-shares the updated Smart Link so confirmations build up step by step.

How signatures build up:

1. The transaction (including known signatures) is serialized and URL-safe encoded into `tx`.
2. The receiver decodes it, computes the transaction hash (`txKey`), and stores it locally by `chainId -> safeAddress -> txKey`.
3. Opening the same transaction again merges signatures by signer address, so each re-shared link can carry more confirmations.
4. The UI then rewrites `?tx=...` to `?id=multisig_<safeAddress>_<txKey>` for a stable local reference.

Note: Smart Links are encoded, not encrypted. Share only with trusted signers.
