# Backend Ledger API

A **ledger-based financial transaction backend** built with **Node.js, Express, and MongoDB**, with a built-in web frontend (**Ledger Bank**).  
The system simulates core banking concepts such as **accounts, transactions, ledger entries, and system treasury funding**, ensuring **transaction consistency and auditability**.

## 📌 Features
- User authentication using **JWT** (cookie or `Authorization: Bearer` header)
- Account creation for users
- Ledger-based balance calculation
- Secure money transfers between accounts
- **Idempotent transactions** to prevent duplicates
- **Race-condition safe transfers** (no double spending under concurrent requests)
- MongoDB **ACID transactions** for consistency
- Transaction history endpoint
- Token blacklist for secure logout

## 🏗️ Architecture Overview

The system follows a **ledger-based financial architecture**.

Instead of storing account balances directly, the balance is **derived from ledger entries**.

```
User
↓
Account
↓
Transaction
↓
Ledger Entries (Credit / Debit)
```
### Ledger Principle
This ensures:
- Auditability
- Financial integrity
- Immutable transaction history (ledger entries cannot be updated or deleted through the app)

## 🧰 Tech Stack

### Backend
- Node.js
- Express.js

### Database
- MongoDB (must be a **replica set**, e.g. MongoDB Atlas, because transfers use transactions)
- Mongoose

### Authentication
- JWT (JSON Web Tokens)

### Frontend
- Plain HTML, CSS and JavaScript (no build step), served from `/frontend`

## 📂 Project Structure
```
Backend-ledger
│
├── frontend
│ ├── index.html
│ ├── styles.css
│ └── app.js
│
├── scripts
│ └── create-system-user.js
│
├── src
│ ├── controllers
│ ├── middleware
│ ├── models
│ ├── routes
│ ├── services
│ └── config
│
├── server.js
├── package.json
└── README.md
```

## 🚀 Getting Started

### 1. Prerequisites
- Node.js 18 or newer
- A MongoDB **replica set**. A free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster works out of the box. A local standalone MongoDB does not support transactions and will fail with `Transaction numbers are only allowed on a replica set member or mongos`.

### 2. Install
```bash
npm install
```

### 3. Configure environment
Create a `.env` file in the project root:

| Variable | Required | Description |
|---|---|---|
| `MONGO_URI` | Yes | MongoDB connection string with a single database name, e.g. `mongodb+srv://USER:PASS@cluster0.xxxxx.mongodb.net/banking?retryWrites=true&w=majority` |
| `JWT_SECRET` | Yes | Secret used to sign login tokens |
| `SYSTEM_EMAIL` | No | Login email for the treasury user (default `treasury@ledger.local`) |
| `SYSTEM_PASSWORD` | No | Password for the treasury user (default `treasury-change-me`). **Change this before deploying.** |
| `EMAIL_USER`, `CLIENT_ID`, `CLIENT_SECRET`, `REFRESH_TOKEN` | No | Gmail OAuth2 credentials. Without them the app works, and email sending is logged as an error and skipped. |

### 4. Create the system (treasury) user
```bash
npm run seed:system
```
This creates the system user and its account. It is safe to run more than once. If `SYSTEM_EMAIL` belongs to an existing user, that user is promoted to system user and an account is created for it if missing.

### 5. Run
```bash
npm run dev      # development (nodemon)
npm start        # production
```
Open **http://localhost:3000** for the web app. A plain-text health check is available at `/health`.

### 6. First transfer
1. Register two users (for example Alice and Bob) and open an account for each.
2. Log in as the system user, go to **Add funds**, and credit Alice's account.
3. Log in as Alice and send money to Bob's account ID.

## 🖥️ Frontend
The frontend lives in `/frontend` and is served by Express from the same origin as the API, so the login cookie works without any CORS setup.

- Register, log in and log out
- Account cards with live balances and a total balance
- Open new accounts and copy account IDs
- Send money, with an idempotency key field and an option to generate a new key after each successful transfer
- Add funds from the treasury (system user only)
- Recent activity built from the transaction history endpoint
- Developer console at the bottom of the page that logs every API request and response

## 🔑 API Endpoints

All endpoints except register, login and logout require a logged-in user (cookie `token` or `Authorization: Bearer <token>`).

### Authentication
Register User
```
POST /api/auth/register
```
Body: `{ "name", "email", "password" }`

Login User
```
POST /api/auth/login
```
Body: `{ "email", "password" }`

Logout
```
POST /api/auth/logout
```
### Accounts
Create Account
```
POST /api/accounts
```
Get User Accounts
```
GET /api/accounts
```
Get Account Balance
```
GET /api/accounts/balance/:accountId
```
### Transactions
Transfer Money
```
POST /api/transactions
```
Get Transaction History (every transaction that touches one of your accounts, newest first, up to 100)
```
GET /api/transactions
```
Create Initial Funds (System Treasury, system user only)
```
POST /api/transactions/system/initial-funds
```
Body: `{ "toAccount", "amount", "idempotencyKey" }`

## 🔁 Transaction Flow
A transfer follows these steps:

1. Validate request (required fields, amount greater than zero, different accounts)
2. Verify the sender account belongs to the logged-in user and the recipient account exists
3. Check idempotency key
4. Verify both accounts are ACTIVE
5. Open a MongoDB transaction
6. Lock the sender account (see **Concurrency and Race Conditions**)
7. Derive the sender balance from the ledger inside the transaction and reject if it is too low
8. Create the transaction record, the debit ledger entry and the credit ledger entry
9. Commit the MongoDB transaction (on any failure everything is rolled back, so no half-finished transfers are stored)
10. Send email notification

## 🧵 Concurrency and Race Conditions
Node.js runs JavaScript on a single thread, so no threads or in-memory locks are needed. The races come from requests interleaving at `await` points, or from several server instances running at once, so they are handled in the database:

- **Double spending:** the sender account is locked at the start of each transfer by incrementing its `lockVersion` field inside the MongoDB transaction. Two simultaneous transfers from the same account conflict, one is retried automatically, and the balance check then sees the updated ledger. The balance check runs inside the same transaction, so a stale balance can never be used.
- **Duplicate requests:** `idempotencyKey` has a unique index. If the same key arrives twice at the same moment, the second request gets the original transaction back with `Transaction already processed` instead of an error.

## 🧪 Example Request
Transfer funds between accounts.
```
POST /api/transactions
```
Request Body:
```json
{
  "fromAccount": "ACCOUNT_ID",
  "toAccount": "ACCOUNT_ID",
  "amount": 200,
  "idempotencyKey": "unique-key-123"
}
```
Sending the same request again with the same `idempotencyKey` returns `Transaction already processed` and does not move money twice. Use a new key for each new payment.

## 🛠️ Testing for Race Conditions
Log in to the web app, open the browser DevTools console, and run:
```js
const post = b => fetch("/api/transactions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)}).then(async r=>({status:r.status,...await r.json()}));
const {accounts} = await (await fetch("/api/accounts")).json();
const bals = await Promise.all(accounts.map(a=>fetch("/api/accounts/balance/"+a._id).then(r=>r.json())));
const i = bals.map(b=>b.balance).indexOf(Math.max(...bals.map(b=>b.balance)));
const from = accounts[i]._id, balance = bals[i].balance;
const to = prompt("Paste the recipient account ID");
const amount = Math.floor(balance*0.6);
const res = await Promise.all([1,2].map(()=>post({fromAccount:from,toAccount:to,amount,idempotencyKey:crypto.randomUUID()})));
console.table(res.map(x=>({status:x.status,message:x.message})));
```
Expected result: one `201` (completed) and one `400` (insufficient balance), and the sender balance never goes negative.

## Security Features
- JWT authentication middleware (stale tokens for deleted users are rejected with 401)
- Token blacklist for logout protection
- Authorization checks for account ownership: you can only send money from your own accounts
- System-user-only access to the initial funds endpoint
- Idempotent transactions to prevent duplicate transfers
- Input validation on transfer amounts and accounts
- Passwords hashed with bcrypt