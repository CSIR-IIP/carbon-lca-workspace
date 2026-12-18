# Carbon LCA — Firebase + Vercel migration

This version keeps the existing React interface and ports the original FastAPI/SQLAlchemy LCA workflow to the Firebase Web SDK.

## Target architecture

- **Frontend:** React 18 + Vite, deployed to Vercel
- **Authentication:** Firebase Authentication (email/password)
- **Database:** Cloud Firestore
- **Backend runtime:** no separate server or Cloud Functions; browser-side application operations and LCA calculations use the Firebase SDK
- **Source control:** GitHub

The Firebase Spark plan supports Authentication (email/password) and Firestore within its free quotas. Spark does **not** allow deployment of Cloud Functions. This migration therefore moves the calculation engine to `frontend/src/calculations.js` and the data/API operations to `frontend/src/api.js`.

> Important: the browser-side calculation port is functionally equivalent to the supplied Python calculation engine, but client-side validation is not a substitute for a trusted server-side calculation service. Firestore rules enforce account roles and data ownership; they cannot enforce every multi-document LCA business invariant. For regulated, audited or high-assurance institutional reporting, obtain approval for a trusted backend or a server-side calculation service.

## What was preserved

- Existing React interface and styling
- Project creation and deletion
- Process creation, rename and deletion
- Input and output flow creation, editing and deletion
- Earlier-process output chaining
- Automatic and fixed material amounts
- Reference product selection
- Mass-allocation inclusion/exclusion
- Emission-factor inventory management
- Direct and carried emissions
- Project contribution calculations
- Administrator/worker roles
- Worker account provisioning and deactivation
- Account password changes and reset emails
- Existing SQLite records through the one-time migration script

The calculation port was compared against the original Python engine for all four supplied projects. The returned project details matched with zero differences in the tested fields.

## Emission-factor inventories

The shared `emissionFactors` collection stores Main Inventory entries with `ownerUid: null` and private Personal Inventory entries with `ownerUid` set to the Firebase user ID. All EF records use the Excel columns `Method`, `Category`, `Indicator`, `Activity UUID_Product UUID`, `Activity Name`, `Geography`, `Reference Product Name`, `Reference Product Unit`, `Reference Product Amount`, and `kg CO2-Eq`. Reference product amounts may be signed as in LCA source datasets, but must be non-zero; `factor` is calculated as `kgCo2Eq / referenceProductAmount`. Legacy `name`, `unit`, and `factor` records are normalized on read.

Workers see only their Personal Inventory tab. Both roles can select Main or Personal factors from the process input picker. A newly entered process EF is saved to the creator's Personal Inventory, and process flows keep a complete EF snapshot and source label. Admins can manage Main and Personal factors; users manage their own Personal factors, including individual deletion or clearing the scoped inventory. Clearing removes managed factors and detaches their process inputs; calculated process outputs are retained. Bulk imports deduplicate against the selected inventory and within the file using the activity/product UUID when present, then write in Firestore-safe batches; records with different UUIDs remain distinct. EF records are reference data and are never decremented by process use. Inventory `.xlsx` / `.xls` / `.csv` import and `.xlsx` export, plus process `.xlsx` export, are handled in the frontend.

Firestore rules allow active users to read Main factors because the current Spark-plan app loads picker records directly from Firestore; rules restrict Main writes to administrators and Personal records to their owner. The UI/API does not expose Main browsing outside process selection, but Firestore cannot distinguish a picker request from a direct client query. Preventing direct Main reads requires moving the picker read behind a trusted backend/Cloud Function, which is not part of this no-Cloud-Functions deployment.

## Important account migration detail

The original app stores usernames and scrypt password hashes in SQLite. Firebase Authentication does not accept these existing hashes as Firebase passwords. **Existing passwords cannot be carried across automatically.**

Create Firebase Authentication accounts for the existing users with new passwords, then map each old username to its new Firebase email in a local `migration-user-map.json` file. The migration script imports roles and ownership profiles, not password hashes.

The supplied database has these accounts:

- `admin` (administrator)
- `worker` (worker)
- `abhishek` (worker)

Do not put real email addresses, passwords, service-account keys, or other credentials in this repository or in chat.

## 1. Create the Firebase project

1. Open [Firebase Console](https://console.firebase.google.com/).
2. Create a project.
3. Keep the project on the **Spark (no-cost)** plan.
4. Add a Web App in Project Settings.
5. In **Authentication → Sign-in method**, enable **Email/Password**.
6. In **Firestore Database**, create a database in production mode. Choose `asia-south1` (Mumbai) if that is the appropriate region for your data; Firestore's database region cannot be changed later.
7. In **Project Settings → General → Your apps**, copy the Web App configuration values.

Set these variables in `frontend/.env.local`:

```dotenv
VITE_FIREBASE_API_KEY=your-web-api-key
VITE_FIREBASE_AUTH_DOMAIN=your-project-id.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your-project-id
VITE_FIREBASE_APP_ID=your-web-app-id
```

These are Firebase Web App configuration values intended for the browser. Firestore Security Rules—not secrecy of the web API key—protect the database.

## 2. Deploy Firestore Security Rules

From the project root, install/use the Firebase CLI and sign in:

```powershell
npx firebase-tools login
npx firebase-tools use YOUR_FIREBASE_PROJECT_ID
npx firebase-tools deploy --only firestore:rules
```

The rules in `firestore.rules` implement:
- signed-in and active account checks
- administrator-only Main Inventory management and user management
- owner-only Personal Inventory reads and writes
- owner-only project/process/flow access for workers
- private ownership of generated process-output factors
- controlled counter increments for numeric record IDs

The first administrator profile is created by the migration script using the Firebase Admin SDK. Do not make the `users` collection publicly writable.

## 3. Create Firebase Authentication users

In Firebase Console → Authentication → Users, create these users using new passwords:

- one account for the existing `admin`
- one account for the existing `worker`
- one account for the existing `abhishek`

Use the email addresses that each person will actually be able to access. Email is now the sign-in identifier; the old username-only login is replaced because Firebase Authentication uses email/password accounts.

## 4. Migrate the existing SQLite data

The original `lca.db` is retained as the migration source. It must **not** be committed to GitHub.

1. Copy the mapping template:

```powershell
Copy-Item .\migration-user-map.example.json .\migration-user-map.json
```

2. Edit `migration-user-map.json` locally and replace the example addresses with the Firebase Authentication emails created in step 3:

```json
{
  "admin": "real-admin-email@organisation.org",
  "worker": "real-worker-email@organisation.org",
  "abhishek": "real-user-email@organisation.org"
}
```

3. In Firebase Console → Project Settings → Service Accounts, generate a Firebase Admin SDK private key and save it locally outside the project folder. Never commit or share it.

4. Install the one-time migration dependency and run a dry run:

```powershell
python -m venv .migration-venv
.\.migration-venv\Scripts\Activate.ps1
pip install -r .\scripts\requirements-migration.txt

python .\scripts\migrate_sqlite_to_firestore.py `
  --sqlite .\lca.db `
  --service-account "$HOME\Downloads\YOUR-SERVICE-ACCOUNT.json" `
  --user-map .\migration-user-map.json `
  --dry-run
```

5. If the dry run lists the expected counts, run the import without `--dry-run`:

```powershell
python .\scripts\migrate_sqlite_to_firestore.py `
  --sqlite .\lca.db `
  --service-account "$HOME\Downloads\YOUR-SERVICE-ACCOUNT.json" `
  --user-map .\migration-user-map.json
```

Expected source record counts from the uploaded database:

| Collection | Records |
|---|---:|
| Users | 3 |
| Projects | 4 |
| Processes | 28 |
| Flows | 136 |
| Emission factors | 84 |

The script is idempotent for the same document IDs and overwrites the corresponding Firestore documents. Verify the Firestore document counts before using the migrated application.

## 5. Install and run the frontend

From the project root:

```powershell
Copy-Item .\frontend\.env.example .\frontend\.env.local
notepad .\frontend\.env.local
```

Fill in the Firebase Web App values, then:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

`npm install` also refreshes `package-lock.json` to include the Firebase SDK dependency added to `package.json`. Do this before pushing the project to GitHub.

To test the production build:

```powershell
npm run build
```

The build output should be created in `frontend/dist`.

## 6. Push to GitHub

Create an empty GitHub repository, then run these commands from the project root:

```powershell
git init
git add .
git status
```

Before committing, confirm that `git status` does **not** show:
- `.env` or `.env.local`
- `lca.db`
- `migration-user-map.json`
- service-account JSON files
- `.venv`, `.migration-venv`, `node_modules` or `dist`

Then:

```powershell
git commit -m "Migrate Carbon LCA to Firebase"
git branch -M main
git remote add origin https://github.com/YOUR_GITHUB_USERNAME/YOUR_REPOSITORY.git
git push -u origin main
```

If the repository already exists, do not run `git init` or add a second remote; update the existing repository instead.

## 7. Deploy the frontend to Vercel

1. Import the GitHub repository into Vercel.
2. Set **Root Directory** to `frontend`.
3. Framework preset: **Vite**.
4. Build command: `npm run build`.
5. Output directory: `dist`.
6. Add the four `VITE_FIREBASE_*` variables from `frontend/.env.local` in Vercel Project Settings → Environment Variables.
7. Deploy.
8. In Firebase Authentication → Settings → Authorized domains, add the Vercel deployment domain (for example, `your-project.vercel.app`).
9. Test sign-in, project loading, process editing, inventory permissions and calculations.

The `frontend/vercel.json` rewrite ensures SPA routes resolve to `index.html`.

## Free-tier and institutional-use limitations

- Firebase Spark has no payment-method requirement for its no-cost products and quotas. Cloud Firestore has limited free daily reads/writes and a 1 GiB stored-data quota; exceeding Spark quotas can cause that product to be disabled until the quota resets.
- Cloud Functions cannot be deployed on Spark. This is why this version has no Firebase server-side functions.
- Vercel Hobby is free but its terms restrict use to personal or non-commercial use. Confirm that the intended CSIR-IIP institutional use is permitted before using Hobby for the official service. A `vercel.app` URL is free; a custom domain may cost money unless the institute provides one.
- This setup has no independent server process. All LCA calculations run in the browser, and Firestore stores source records.
- Worker deletion in this no-Cloud-Functions version deactivates the Firebase profile and transfers owned records; it does not delete the Firebase Authentication identity. An administrator can separately remove the Auth identity in Firebase Console if required.
- Keep a separate backup/export of the Firestore data. Free-tier availability is not a backup or uptime guarantee.

## Legacy files

`main.py`, `requirements.txt` and `lca.db` are retained as the original FastAPI/SQLite source and migration reference. The deployed frontend does not call FastAPI. Do not run the old API and the Firebase-backed app against the same user workflow after cutover.
