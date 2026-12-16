# DevVault Phase 10 — WS5-I: Off-Site Bucket & Encryption Key Provisioning Report

**Date:** 2026-12-16  
**Workstream:** Phase 10 — WS5-I (Off-Site Bucket & Encryption Key Provisioning)  
**Repository:** `arman080325/DevVault`  
**Worktree / Branch:** `D:\Projects\DevVault-phase10-ws5i` / `docs/phase-10-ws5i-offsite-provisioning`  
**Baseline Commit:** `d0a98a1ba1e641eddc450b0381053c5e961804e0` (`origin/main`)  
**Status:** Provisioning & owner confirmations complete; final closure report prepared (uncommitted local report awaiting owner commit/push approval)

---

## 1. Final Status Matrix

| WS5-I Item | Status | Verification Method & Notes |
| --- | --- | --- |
| **Cloudflare Account & R2 Bucket (`devvault-backups`)** | **PASS** | Verified via Cloudflare MCP (`APAC`, `Standard`, `default` jurisdiction, `domains/custom: []`, `r2.dev` `enabled: false`). |
| **Uploader Token (`devvault-backup-uploader`)** | **PARTIAL** *(Owner-Confirmed)* | Owner Dashboard screenshot confirms `Active`, scoped exclusively to `devvault-backups`, `Object Read & Write`. **API-side MCP verification unavailable** (`GET /accounts/{id}/tokens` returned HTTP `403` / `code 9109`: MCP OAuth scope lacks `account-api-tokens.write`). |
| **Retention-Admin Token (`devvault-backup-retention-admin`)** | **PARTIAL** *(Owner-Confirmed)* | Owner Dashboard screenshot confirms `Active`, scoped exclusively to `devvault-backups`, `Object Read & Write`. **API-side MCP verification unavailable** (same HTTP `403` OAuth scope boundary). |
| **`age` CLI Installation (`FiloSottile.age`)** | **PASS** | `age --version` → `v1.4.0`; `age-keygen --version` → `v1.4.0`. |
| **Local `age` Keypair & Public Recipient** | **PASS** | `C:\Users\ASUS\.config\age\devvault-backup.key` exists (`LAPTOP-DDAEQV9G\ASUS: FullControl`, inheritance removed); public recipient derived (`age1pq1...`, 1,959 chars) and verified via encrypt/decrypt roundtrip. |
| **Owner Saved Both R2 Token Credentials in Password Manager** | **CONFIRMED** | Owner explicitly confirmed both R2 API token credentials (uploader and retention-admin, including Access Key ID, Secret Access Key, and S3 Endpoint) are saved in password manager. |
| **Owner Created & Verified 2 Offline Copies of `age` Private Key** | **CONFIRMED** | Owner explicitly confirmed two independent secure offline copies of `C:\Users\ASUS\.config\age\devvault-backup.key` have been created and verified. |

---

## 2. Cloudflare Account & R2 Bucket Verification

Verified via connected Cloudflare MCP (`whoami`, `GET /accounts`, `GET /accounts/{account_id}/r2/buckets/devvault-backups`, `domains/custom`, `domains/managed`):

- **Authenticated User:** `armankhan082020@gmail.com` (`user:370d847c3d74d6aee24b8559fe9a8e8c`)
- **Account Name / Type:** `Armankhan082020@gmail.com's Account` (`standard`)
- **Account ID (Masked):** `ae96f1...f4bc`
- **Bucket Name:** `devvault-backups` (created `2026-12-16T09:30:04.774Z`)
- **Storage Class / Location / Jurisdiction:** `Standard` / `APAC` / `default`
- **Public Access:** `domains/custom` returned `domains: []`; `domains/managed` returned `enabled: false`.

---

## 3. R2 API Tokens Verification & Permission Limitations

### 3.1 Evidence Summary
- **API-Side MCP Check:** `GET /accounts/{account_id}/tokens` returned `HTTP 403` (`code 9109: Unauthorized to access requested resource` — current MCP OAuth connection lacks `account-api-tokens.write`). API-side token listing is therefore **UNVERIFIED via MCP**.
- **Owner-Provided Dashboard Screenshot Evidence:**
  - `devvault-backup-uploader` — `Active`, scoped exclusively to `devvault-backups`, permission `Object Read & Write`.
  - `devvault-backup-retention-admin` — `Active`, scoped exclusively to `devvault-backups`, permission `Object Read & Write`.
- **Credential Hygiene:** Zero token secrets, access keys, or secret keys were retrieved, displayed, logged, or committed.

### 3.2 Explicit R2 Permission Model Limitations
- **`devvault-backup-uploader`:** Cloudflare R2's `Object Read & Write` permission **includes `DeleteObject` capability** within `devvault-backups` (`PutObject`-only without delete is not available in R2's token permission model). Future backup scripts must **never** issue delete commands or destructive sync flags (`--delete`).
- **`devvault-backup-retention-admin`:** This is **not** a delete-only token; `Object Read & Write` also permits reading (`GetObject`, `ListObjects`) and writing (`PutObject`) within `devvault-backups`. No lifecycle deletion rules or automatic deletions were configured.

---

## 4. `age` Encryption CLI & Local Keypair Verification

- **`age` CLI Versions:** `age --version` → `v1.4.0`; `age-keygen --version` → `v1.4.0`.
- **Private Key Path & Presence:** `C:\Users\ASUS\.config\age\devvault-backup.key` (`Test-Path` = `True`, inheritance removed, ACL restricted exclusively to `LAPTOP-DDAEQV9G\ASUS: FullControl`). Private key contents (`AGE-SECRET-KEY-1...`) were never printed, logged, or committed.
- **Public Recipient Derived via `age-keygen -y` (1,959 chars, `age v1.4.0` post-quantum hybrid `age1pq1...`):**
  ```text
  age1pq1vh5m876n5utsdp9l3zdm6yd468r99zcj3gynesd28sa6tqy69wk2gjyg48nd9tw3h26dp76043rpsu0n0p0ynp55ddeexutwvgsjeystf2gh89m5qgepwxqs9gzqnethqxy9n9xea982h7puxze8uq9vnxzl2jr3nj4yl7zj65jnr3xqgtsutzf5eyu0h3wzhn6ue5avf5g35una093jn0ynn6zvjv06sp5swycuqpmqka2upcqu6a49082yyem0yjheae6d8zn5uhx93t2m5qqyjfrclq2uqh4v6kuc32d0ghgy7dt87cpdne2k8n9y4gtmzxtfk4ljekjmlgmuhympnh9xfq2xxsv4z36amwrv6cl98psjf2ndu8qncqmprykfwep5jndezj7vnfnqyjrlqr4jt4k9tlgny40kwekfx2f7u6qhu2dvq6cs9qayt3c0jd6hkujc5q3tezn2hr386phrrz4n3e2ydcn6r2dazrtekcxfg0pg28rgt6l4y666gtkhlx4u5jcyudkylwkync4xpzkslvy3wpp5359mmsh9zsdd33sq5u5de0yljrfk63gfj429nrytj76mkftylyz4j7wuvq3dqr3v7x5n55dzldzm6tmnhfwgpyt0adejdwzp2m6rgcsq9zjcnyhss4zeywj7ygymmz46yzldvu69ca7rnx6y023g88m5ytnnx9jsww4jewpcxt3ylr9x2aum0txkcq3fs5yg3a9rph6mj50uwe86ayx3ks5x8l72tnxtd9fvknt0228vc75657pn4a7gtwkn00wsxkzjt5gqfkeqfj99kzeq4z032ufl0fvlsy38mmlnyqtzsc3qkq0g3d6vnfjjuxjn3ncmz9ddvv3zuu3qrzex5hr6wd5lq3g6sgh3cc7wgzn8per3xs952ajdhpmth993dj98dcuyf30x90lvsfymlqrgsk6tjqeftcn9gssj8s99hxr9p8rfqpc3p0zevum8w089mvvkgw7pmx3udnvv572kkp7wkzez0nunryyz82xcj2pdgh8urxg07ne4y8ehguy45tuywv4clyzagqvecpx35eapgcqkcc03dg6fmw96rpue0tkqsxtelxdy973umscus984sg3thqhc2pyv94vpvuex0j49h963yt59wkcx409u5aw273axpp8cvgcrls2x95w9kwqvq6eywgm0nyeddj3yuajdrqur36wn0fkwtnpc2vypdyyu42zhajn89m3zj5w8vvfetu47er9fp7xsjn5wpdskzp5sc4g7mngycaaprr26dw2qgdkys5tp6qrqpefuy4urr3kvz9qkqcz8eryrlh09ddmmrvvx7ya4y4xwgajf5uxx5t2xv5wj8v52nxevvveem7wpzm63jfkuvwvyeysr2yjclxctr0gpkcxtzfcrcfzgpl7zua55c39vj7hd6e872u7wsmkz34whz5z4wvn20jad57y0m5delh2zk4xwkkzlnsts4sddpvxgfe8mkmp4h807w5f4pzr6afq35gkvdm87kr246xrqj3946d48d093s2tk0230p3q3ux2qtna35jgf48aj0qymganc5pet0x7rrcjzddj9rsk65288f9psw7652l83cp6rtp8jj0qfa2x9jgu8e3qnzzu68j2z6seysznss3g3h7mjz6e7np8k7fclpxkxec2tayzrwd56w426d9pzhaqx39p3gfspsg58yqcekyjmp29jyuuqv9fpfm00crf0wu6cz3q6ve7fqt0ykwtffrd7jumzmfy22yk8zejjpkvlzgukk8zcmqy5vsgmgs5xwyclxfpldjvafzcwrxf6va26v4qz23sdmyg806ne6zvl258t0873laag3qvz07ku6tw89w9kjve0xmfsyf098rmy2vtl60mva60344wdn0n2qs79g5rjjhs9
  ```
- **Roundtrip Verification:** `age -a -r <pubKey> | age -d -i C:\Users\ASUS\.config\age\devvault-backup.key` returned `ws5i-final-audit-roundtrip-ok`.

---

## 5. Owner Confirmations (`CONFIRMED`)

The owner has explicitly confirmed:
1. Both R2 API token credentials (`devvault-backup-uploader` and `devvault-backup-retention-admin`, including Access Key ID, Secret Access Key, and S3 Endpoint) have been saved in the owner's password manager.
2. Two independent secure offline copies of `C:\Users\ASUS\.config\age\devvault-backup.key` have been created and verified.

---

## 6. Strict Boundaries Confirmation

- No R2 objects were uploaded or deleted; no lifecycle rules were configured.
- Neither Supabase project (`jjzwpydspnhpoxhckeko` nor `zsjrkwcdyxtbnbbkeleo`) was accessed or modified.
- No GitHub Secrets or workflows were created; `main` and the primary workspace were not modified; WS5-J has not started.
- Report remains uncommitted awaiting owner review.
