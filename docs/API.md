# khidma-api reference

Base URL (production): `https://khidma-api-vzbw.onrender.com`. All routes are under `/api` except `/health`.
The free Render service sleeps after 15 minutes. The first request after a pause can take about a minute.

## Conventions

- JSON in, JSON out. Send `Content-Type: application/json`. Body limit is 100 KB.
- Language: Arabic only (`ar`). All response messages, validation field errors, and OTP emails are returned in Arabic regardless of `Accept-Language`.
- Auth: `Authorization: Bearer <token>`. The token comes from register or login. Roles: `customer`, `provider`, `admin`. Access tokens last 15 minutes; refresh tokens last 30 days.
- **Unified Response Envelope (Success):**
  - Every successful response has `{ "success": true, "message": string, "data": T }` and, for paginated lists, `"meta": { "page": number, "limit": number, "total": number, "totalPages": number }`.
  - List endpoints return the array directly in `"data"`. Single-resource endpoints return the resource object directly in `"data"`. Action/mutation endpoints without a payload return `"data": null`.
- **Unified Response Envelope (Error):**
  - Every error response (including 404 unknown routes and invalid JSON bodies) returns:
    `{ "success": false, "message": string, "error": { "code": string, "message": string, "fields"?: { "<field>": ["..."] } } }`
  - `message` appears both at top-level and inside `error` in Arabic.
  - `error.code` is a stable `UPPER_SNAKE_CASE` identifier (for example `VALIDATION_ERROR`, `INVALID_JSON`, `PAYLOAD_TOO_LARGE`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `EMAIL_TAKEN`, `PHONE_TAKEN`, `OTP_INVALID`, `OTP_TOO_MANY_ATTEMPTS`, `TOO_MANY_REQUESTS`, `INVALID_CREDENTIALS`, `USER_NOT_FOUND`, `REFRESH_INVALID`, `MAINTENANCE_MODE`, `INTERNAL_ERROR`).
- Status codes: 400 invalid input, JSON syntax error, or wrong code, 401 not signed in or wrong credentials, 403 wrong role, 404 not found, 409 already exists, 413 body too large, 429 too many requests or attempts, 503 maintenance or uploads unavailable.
- Maintenance mode: while on, every route returns 503 except `/health`, `POST /api/auth/login`, `GET /api/settings/public` and `/api/admin/*`. Only admins can sign in.
- Phone format: Egyptian mobile numbers (`010`, `011`, `012`, `015` — `01XXXXXXXXX`, `+201XXXXXXXXX`, `201XXXXXXXXX`, `00201XXXXXXXXX`, including Arabic digits). Stored and returned in normalized E.164 format (`+201XXXXXXXXX`). Dates: `YYYY-MM-DD`. Emails are lowercased by the server.
- Image fields are plain URLs. Upload the file to Cloudinary (see Image upload), then send the returned `secure_url`.

## Health and settings

| Method and path            | Auth | Response `data`                                                                                                                                        |
| -------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /health`              | none | `{ "ok": true }`                                                                                                                                       |
| `GET /api/settings/public` | none | `{ "appName": string, "logoUrl": string or null, "maintenanceMode": boolean, "theme": { "light": {...}, "dark": {...} } }`                             |
| `GET /api/categories`      | none | `[{ "id", "nameAr", "nameEn", "imageUrl", "sortOrder" }]`. `imageUrl` is never null: a category with no image returns a default placeholder image URL. |

### `GET /api/banners`

Public. The active hero banners for the home page, in display order. Response `data`: `[{ "id", "imageUrl", "titleAr", "titleEn", "linkUrl", "sortOrder" }]`. `titleAr`, `titleEn` and `linkUrl` can be null. `linkUrl` is a site path like `/providers` or a full URL. An empty list means the site shows its built-in banners.

## Sign up and sign in

### `POST /api/auth/register`

Creates the account in one step without OTP verification (rate-limited to 10 requests per 15 minutes per IP).
Customer body: `{ "role": "customer", "name", "phone", "password" }`, with optional `"email"`, optional `"birthDate"`, and optional `"cityId": number` (from `GET /api/cities`).
Provider body: `{ "role": "provider", "name", "phone", "password", "categoryId": number }`, with optional `"email"`, optional `"birthDate"`, optional `"cityId": number` (defaults to `155` Nabaroh), optional `"photoUrl": url`, optional `"yearsOfExperience": whole number 0 to 60`, optional `"bio": text up to 1000 characters`.
Limits: name 2 to 100 characters, password 6 to 128 characters. Egyptian mobile numbers are normalized to `+201XXXXXXXXX`.
Response 201: `data: { "token", "refreshToken", "expiresIn": 900, "user": { "id", "role" } }` with `message`. `token` is the access token (15 minutes). Send it as `Authorization: Bearer`. See "Sessions" below.
Errors: 400 `VALIDATION_ERROR`, `CATEGORY_NOT_FOUND`, `CITY_NOT_FOUND` or `CITY_OUT_OF_SUPPORT` (when `cityId` is outside Nabaroh, Dakahlia), 409 `PHONE_TAKEN` or `EMAIL_TAKEN`, 429 `TOO_MANY_REQUESTS`.

### `POST /api/auth/login`

Customer/Provider body: `{ "phone": string, "password": string }`. `phone` accepts `01XXXXXXXXX` or `+201XXXXXXXXX` and is matched against normalized and legacy phone formats.
Admin accounts can still sign in with `{ "email": string, "password": string }` (or `{ "identifier": email, "password": string }`) or via `POST /api/admin/login`.
Response 200: `data: { "token", "refreshToken", "expiresIn": 900, "user": { "id", "role", "name" } }`, with `message` (signed in, or account restored when a hidden account is restored by signing in).
Errors: 401 `INVALID_CREDENTIALS`, 503 `MAINTENANCE_MODE` (non-admin).

### `GET /api/auth/me` (any signed-in user)

Response `data`: `{ "user": { "id", "role", "name", "phone", "email", "birthDate", "cityId" }, "provider"?: {...}, "city"?: {...} }`. `email` and `birthDate` can be `null`. `cityId` and `city` are for customers (null when they have not picked a city); `city` is `{ "id", "nameAr", "nameEn", "governorateId", "governorateNameAr", "governorateNameEn" }`. `provider` is only there for providers: `{ "categoryId", "categoryNameAr", "categoryNameEn", "cityId", "cityNameAr", "cityNameEn", "governorateId", "governorateNameAr", "governorateNameEn", "photoUrl" (stored value, can be null), "yearsOfExperience", "bio", "isActive" }`.

### `POST /api/auth/forgot-password/request-otp`

Body: `{ "email": string }`. If the email has an account, sends a 6-digit reset code (valid 10 minutes). Always answers 200 with `data: null` and `message` the same way, so it does not reveal which emails are registered. Asking again within 60 seconds sends nothing new.

### `POST /api/auth/forgot-password/reset`

Body: `{ "email", "otp" (6 digits), "newPassword" (6 to 128 characters) }`. Codes work once, 5 wrong attempts allowed. Response 200: `data: null` with `message`. Errors: 400 `OTP_INVALID`, 429 `OTP_TOO_MANY_ATTEMPTS`. It does not sign the user in: call login afterwards. Every session of that user is ended.

### Sessions

The access token lasts 15 minutes. The refresh token lasts 30 days, counted from its last use, and works once.

#### `POST /api/auth/refresh`

Body: `{ "refreshToken" }`. Response 200: `data: { "token", "refreshToken", "expiresIn" }` with `message`. Store the new refresh token, the old one stops working. Sending an old refresh token again ends the whole session. Error: 401 `REFRESH_INVALID`.

#### `POST /api/auth/logout`

Body (optional): `{ "refreshToken" }`. With the access token header, the refresh token, or both. Ends the session on the server at once, so the access token stops working too. Always 200 with `data: null` and `message`.

#### `POST /api/auth/change-password` (signed in)

Body: `{ "currentPassword", "newPassword" (6 to 128) }`. Response 200: `data: null` with `message`. Signs out every other session, this one stays. Error: 400 `CURRENT_PASSWORD_WRONG`.

#### `POST /api/auth/change-email/request-otp` (signed in)

Body: `{ "newEmail", "password" }`. Sends a 6-digit code to the new address (valid 10 minutes, one per 60 seconds). Response 200: `data: null` with `message`. Errors: 400 `CURRENT_PASSWORD_WRONG`, 409 `EMAIL_TAKEN`, 429 `TOO_MANY_REQUESTS`.

#### `POST /api/auth/change-email` (signed in)

Body: `{ "newEmail", "otp" }`. Response 200: `data: { "email" }` with `message`. Errors: 400 `OTP_INVALID`, 409 `EMAIL_TAKEN`, 429 `OTP_TOO_MANY_ATTEMPTS`.

#### `POST /api/auth/change-phone` (signed in)

Body: `{ "newPhone", "password" }`. The Egyptian mobile phone is normalized to `+201XXXXXXXXX` (no SMS OTP), so only the password is needed. Response 200: `data: { "phone" }` with `message`. Errors: 400 `CURRENT_PASSWORD_WRONG`, 409 `PHONE_TAKEN`.

## CORS

Browsers may call the API directly. Set `CORS_ORIGINS` (comma-separated, for example `https://khidma.example`) to allow only those origins. Unset, any origin is allowed. Auth is the `Authorization: Bearer` header, so cookies are not sent cross-origin (no credentials).

### `DELETE /api/auth/me` (customer or provider)

Hides the account. It is deleted after 30 days without sign-in, and signing in again restores it. Response 200: `data: null` with `message`. Admin gets 403 `FORBIDDEN`.

## Locations

Public, no sign-in. Currently restricted to **Dakahlia** (`id: 4`) and **Nabaroh** (`id: 155`).

### `GET /api/governorates`

Search ignores Arabic letter variants (أ إ آ = ا, ى = ي, ة = ه) and diacritics.
Optional `q`: governorates whose Arabic or English name contains it (case-insensitive).
Response `data`: `[{ "id", "nameAr", "nameEn" }]` (currently Dakahlia only).

### `GET /api/cities`

Currently returns Nabaroh (Dakahlia) only. Search ignores Arabic letter variants and diacritics. Optional query: `q` (Arabic or English name contains it), `id` (only that city), `governorateId` (only that governorate), `limit` (default 50, max 100). Rows come ordered by governorate, then city.
Response `data`: `[{ "id", "governorateId", "nameAr", "nameEn", "governorateNameAr", "governorateNameEn" }]`.

### `GET /api/governorates/:id/cities`

Optional `q`: cities of that governorate whose Arabic or English name contains it.
Response `data`: `{ "governorate": { "id", "nameAr", "nameEn" }, "cities": [{ "id", "governorateId", "nameAr", "nameEn" }] }`. Errors: 404 `NOT_FOUND` for an unknown governorate, 400 `CITY_OUT_OF_SUPPORT` for governorates other than Dakahlia (`4`).

### `POST /api/locations/check`

Checks whether GPS coordinates fall inside the supported area (**Markaz Nabaroh**, Dakahlia) using its GeoJSON polygon boundary.
Body: `{ "lat": number (-90..90), "lng": number (-180..180) }`.
Response 200 when inside Nabaroh: `data: { "supported": true, "city": { "id", "governorateId", "nameAr", "nameEn", "governorateNameAr", "governorateNameEn" } }` with Arabic `message`.
Response 200 when outside Nabaroh: `data: { "supported": false, "city": null }` with Arabic `message` (`"الخدمة غير متاحة في منطقتك حاليا."`).
Errors: 400 `VALIDATION_ERROR` for invalid or out-of-range coordinates.

Each provider has a `cityId`. The city gives the governorate.

## Providers

### `GET /api/providers`

Public list, best rated first. Query: `categoryId`, `cityId`, `governorateId`, `q` (name contains, ignoring Arabic letter variants and diacritics, or phone contains when q is 3+ digits; 010... also finds +2010...), `page` (default 1), `limit` (default 20, max 50).
Response: `data: [Provider]`, `meta: { "page", "limit", "total", "totalPages" }`.
Provider item: `{ "id", "name", "age", "cityId", "cityNameAr", "cityNameEn", "governorateId", "governorateNameAr", "governorateNameEn", "photoUrl", "yearsOfExperience", "categoryId", "categoryNameAr", "categoryNameEn", "avgRating", "ratingsCount" }`. `avgRating` is null with no ratings. `photoUrl` is never null on public routes: a provider with no photo returns a default placeholder image URL (admin routes show the stored value, which can be null).

### `GET /api/providers/:id`

Same fields plus `"bio"`, `"phone"`, `"callUrl"` (`tel:...`) and `"whatsappUrl"` (`https://wa.me/...`) directly in `data`. 404 `PROVIDER_NOT_FOUND` if hidden or deactivated.

### `PATCH /api/providers/me` (provider)

Any of `name`, `birthDate` (date or null to clear it), `cityId`, `categoryId`, `photoUrl` (url or null), `yearsOfExperience` (0 to 60 or null), `bio` (up to 1000 characters or null). At least one field. 400 `CITY_NOT_FOUND` for an unknown city, 400 `CITY_OUT_OF_SUPPORT` for any city other than Nabaroh (`155`). Response 200: `data: null` with `message`.

### `PATCH /api/customers/me` (customer)

Any of `name`, `birthDate` (date or null to clear it), `cityId` (a city id or null to clear it). At least one field. 400 `CITY_NOT_FOUND` for an unknown city, 400 `CITY_OUT_OF_SUPPORT` for any city other than Nabaroh (`155`). Response 200: `data: null` with `message`.

## Ratings

### `GET /api/providers/:id/ratings`

Response `data`: `[{ "id", "raterName", "stars", "comment", "createdAt", "mine" }]` (latest 100). `mine` is true for ratings the signed-in caller gave (send the access token to get it) and false for everyone else, and for guests.

### `POST /api/providers/:id/ratings`

Works signed in or as a guest. Body: `{ "stars": 1-5, "comment"?: string (max 1000), "name"?, "phone"? }`.
Signed-in customers use their own name and phone. Guests must send `name` and `phone`.
One rating per provider per phone number (409 `ALREADY_RATED` on repeat). Rating your own number gives 400 `FORBIDDEN`.
Response 201: `data: { "id" }` with `message`.

### `DELETE /api/providers/:id/ratings/:ratingId` (signed in)

Deletes a rating the signed-in user gave. After that the user can rate the provider again. Guest ratings have no owner and cannot be deleted here. Response 200: `data: null` with `message`. Errors: 401 `UNAUTHORIZED`, 404 `RATING_NOT_FOUND`.

## Image upload

The app uploads the file straight to Cloudinary. The server only signs the request, so the API secret stays on the server.

### `POST /api/uploads/sign` (signed in)

Body: `{ "purpose": "provider" | "category" | "logo" | "banner" }`. `provider` is for providers (their own profile photo), `category`, `logo` and `banner` are for admins. Other roles get 403 `FORBIDDEN`. Returns 503 `UPLOADS_UNAVAILABLE` until Cloudinary is configured on the server.
Response 200: `data: { "uploadUrl": string, "apiKey": string, "signature": string, "params": { ... } }` with `message`.

Then send a `multipart/form-data` POST to `uploadUrl` with these fields: `file` (the image), `api_key` (= `apiKey`), `signature`, and every key in `params` exactly as returned (`timestamp`, `folder`, `allowed_formats`, and for providers `public_id`, `overwrite`, `invalidate`). Do not change or add signed values. The signature is valid for 1 hour.
Cloudinary replies with JSON that includes `secure_url`. Save that URL with `PATCH /api/providers/me` (`photoUrl`), or the admin category, banner and settings routes (`imageUrl`, `logoUrl`).
Allowed formats: jpg, jpeg, png, webp. A provider has one photo: uploading again replaces it (same URL, new version).

## Admin (role `admin`)

Admin signs in with `POST /api/admin/login` (`{ "email", "password" }`) or with email on `POST /api/auth/login`.

| Method and path                         | Body or query                                                                | Response `data` (inside envelope)                                                                                                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/admin/login`                 | `{ email, password }` (public)                                               | `{ token, refreshToken, expiresIn, user: { id, role, name } }` + `message`                                                                                                                            |
| `POST /api/admin/users/:id/reset-password` | `{ newPassword }` (6 to 128 chars; non-admin users only)                  | `null` + `message`. Revokes user sessions. 404 `USER_NOT_FOUND`, 403 `FORBIDDEN` for admins                                                                                                           |
| `POST /api/admin/categories`            | `{ nameAr, nameEn?, imageUrl?, sortOrder? }` (`nameEn` defaults to `nameAr`) | 201 `{ id, nameAr, nameEn, imageUrl, sortOrder }` + `message`                                                                                                                                         |
| `PATCH /api/admin/categories/:id`       | any of the same fields                                                       | `{ id, nameAr, nameEn, imageUrl, sortOrder }` + `message`                                                                                                                                             |
| `DELETE /api/admin/categories/:id`      | none                                                                         | `null` + `message`. 409 `CONFLICT` if providers use it                                                                                                                                                |
| `GET /api/admin/banners`                | none                                                                         | `[{ id, imageUrl, titleAr, titleEn, linkUrl, sortOrder, isActive }]`, including inactive ones                                                                                                         |
| `POST /api/admin/banners`               | `{ imageUrl (url), titleAr?, titleEn?, linkUrl?, sortOrder?, isActive? }`    | 201 banner object + `message`                                                                                                                                                                         |
| `PATCH /api/admin/banners/:id`          | any of the same fields                                                       | updated banner object + `message`                                                                                                                                                                     |
| `DELETE /api/admin/banners/:id`         | none                                                                         | `null` + `message`                                                                                                                                                                                    |
| `GET /api/admin/providers`              | `page`, `limit` (max 100)                                                    | `[{ id, name, phone, email, age, cityId, cityNameAr, cityNameEn, governorateId, categoryId, photoUrl, yearsOfExperience, bio, isActive, hiddenAt }]`, with `meta: { page, limit, total, totalPages }` |
| `PATCH /api/admin/providers/:id/active` | `{ isActive: boolean }`                                                      | `{ id, isActive }` + `message`                                                                                                                                                                        |
| `GET /api/admin/customers`              | `page`, `limit`                                                              | `[{ id, name, phone, email, age, hiddenAt, createdAt }]`, with `meta: { page, limit, total, totalPages }`                                                                                             |
| `GET /api/admin/settings`               | none                                                                         | same as public settings                                                                                                                                                                               |
| `PUT /api/admin/settings`               | any of `{ appName, logoUrl (url or null), maintenanceMode, theme }`          | updated settings + `message`                                                                                                                                                                          |
