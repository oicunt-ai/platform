# Phase 06A.1 — Keycloak proof of concept

**Blocked at preflight on 2026-11-30.** Docker CLI 29.9.3 and Compose 5.7.0 were available, but the default Windows context returned permission denied for `npipe:////./pipe/docker_engine` on both server version and container listing. It also reported an unreadable Docker user configuration. No image was pulled and no experiment resources were created. Available host memory was 743 MiB out of 7,885 MiB, measured with Node's OS API before any startup. Netstat showed no TCP entries for ports 8091 or 8092. Existing Docker resource inventory is unavailable with this session's permissions.

The approved [service architecture](../identity-service.md), [token contract](../contracts/identity-token-contract.md) and [engine ADR](identity-authentication-engine.md) define the experiment. All three repositories were clean on entry. Platform was on `main` at `4e89986840780c15dca2a875bd23f4609ad50e4c`, AI Platform was on `main` at `d98301491a112c94cd7e806622dbcf82ad973475`, and BILLY was on `feat/billy-1.0` at `c966b99290d4bf5c8eaa7128050da9c9cb7cb1d8`.

## Image and evidence

- **PASS — publication and selection.** Keycloak `26.8.2` remains the upstream release listed for this review. Select build `26.8.2-3`, published by Keycloak's release account, and pin its Linux AMD64 manifest from the project's Docker Hub repository. The vendor identifies this rebuild as bundling Red Hat OpenJDK **21.0.13.1**, fixed for CVE-2026-114938. The older image builds `26.8.2-1` and `26.8.2-2` are affected. The 26.8.2 release notes also list fixes relevant to claim mapping and logout. This selection is a publication check. Local pull, image inspection and Java execution remain unverified. [Release](https://www.keycloak.org/2026/11/keycloak-2682-released) · [Advisories](https://github.com/keycloak/keycloak/security/advisories) · [JVM advisory](https://www.keycloak.org/2026/11/java4shell-vulnerability-cve-2026-114938) · [Project tags](https://hub.docker.com/r/keycloak/keycloak/tags) · [Published AMD64 manifest](https://hub.docker.com/layers/keycloak/keycloak/26.8.2-3/images/sha256-75b5c435a83b530caba5923922f93d47b2e3f8b4ad9e79200581122996653e55).
- **NOT VERIFIED — database runtime.** The proposed image is `docker.io/library/postgres:17.12-bookworm`. PostgreSQL 17.12 is a patched upstream release on a Keycloak-supported major. Record the pulled PostgreSQL digest and server version during the run. [PostgreSQL release](https://www.postgresql.org/docs/17/release-17-12.html) · [Official image](https://hub.docker.com/_/postgres) · [Keycloak support](https://www.keycloak.org/server/supported-configurations).
- **PASS — offline Gateway baseline.** The existing [JWKS unit suite](../../services/api-gateway/tests/unit/jwks-token-verifier.test.ts) passed 14 of 14 tests. It uses local fixtures and a mocked fetch, including wrong issuer/audience, invalid signature, expiry and missing tenant. The source accepts the basic RS256 identity shape, parses the JOSE type without enforcing it, does not map Keycloak's `resource_access` roles, and can retain a known cached key past its TTL or defer unknown-key refresh during the cache throttle. Production needs the stricter Phase 06C profile. These tests do not establish interoperability with a running Keycloak instance. [Verifier](../../services/api-gateway/src/infrastructure/jwt/jwks-token-verifier.ts).
- **PASS — experiment mutation scope.** Only read-only Docker commands were issued. No experiment container, volume, network, or credential file was created. **NOT VERIFIED** for pre/post inventory of existing Docker assets, since listing is denied.
- **PASS — bootstrap syntax.** The Compose CLI parsed the example with synthetic interpolation values, and PowerShell parsed the four command blocks. Startup, networking and command behavior against Docker remain unverified.

| Verification item                                                       | Status       | Evidence or result still needed                                                                                                                                                                        |
| ----------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repository instructions, branch/revision and entry status               | PASS         | Read the applicable instructions and approved documents, and recorded the clean baseline above.                                                                                                        |
| Docker daemon access                                                    | FAIL         | Windows named-pipe permission denied. Operator must run under an existing Docker-authorized account.                                                                                                   |
| Host memory and candidate ports                                         | PASS         | 743 MiB free before startup, with no TCP entries for 8091 or 8092 in the host snapshot. This free-memory snapshot is insufficient for the proposed combined container budgets. Recheck before the run. |
| Isolated startup, Java and PostgreSQL version                           | NOT VERIFIED | Requires an authorized host run and local digest, Java and SQL output.                                                                                                                                 |
| Startup, readiness, CPU and memory                                      | NOT VERIFIED | No startup duration, readiness duration, idle and auth samples, sampled peaks or combined container consumption. Host available memory is the only observation.                                        |
| Discovery, code issuance, S256, client authentication and code exchange | NOT VERIFIED | Use only interactive authorization code flow. Confirm registered endpoints and successful exchange.                                                                                                    |
| OAuth state and OIDC nonce                                              | NOT VERIFIED | Check at the relying party using its bound login transaction and the signed ID token.                                                                                                                  |
| Single-use code, PKCE, redirect and client authentication rejection     | NOT VERIFIED | Confirm Keycloak rejects invalid transactions against only the isolated client.                                                                                                                        |
| Account and tenant isolation                                            | NOT VERIFIED | Compare two granted users, an unentitled user and a user lacking the trusted tenant attribute. Verify protected profile attributes and absence of scope-based privilege elevation.                     |
| Keycloak token claims and JWKS                                          | NOT VERIFIED | Capture a sanitized decoded header/claim projection after actual signature verification. No runtime claims are available to report. The approved contract contains an illustrative example.            |
| Gateway rejection of real or derived test inputs                        | NOT VERIFIED | Keycloak-issued inputs are pending. Offline fixtures pass as noted above. Explicitly test ID-token rejection and missing mapped product entitlement in the contract verifier.                          |
| Signing-key lifecycle                                                   | NOT VERIFIED | Check old/new `kid` coverage before promotion, overlap, fresh JWKS behavior and retirement.                                                                                                            |
| Refresh rotation and concurrency                                        | NOT VERIFIED | Check successful refresh, stale refresh reuse, concurrent refreshes, and refresh after session removal and account suspension. Record grant results and previously issued bearer validity separately.  |
| Product sign-out and central SSO                                        | NOT VERIFIED | Check product revocation and whether subsequent authorization reuses the Accounts browser session. Check effect on a second BILLY session.                                                             |
| Central sign-out and back-channel logout                                | NOT VERIFIED | Check end session, subsequent refresh, signed logout receipt, replay handling, and residual bearer lifetime.                                                                                           |
| PostgreSQL and session persistence                                      | NOT VERIFIED | Restart only Keycloak and compare realm, client, users, protected attributes, signing keys and active session behavior.                                                                                |
| Runtime cleanup                                                         | NOT VERIFIED | No resources were created, so teardown and post-run inventory remain pending for an actual run.                                                                                                        |

## Operator-run bootstrap

Run these PowerShell blocks in order from a Docker-authorized desktop session. They stage the two isolated containers and collect startup and idle evidence. Realm configuration and authentication checks follow below. The recorded run must include those checks to close Phase 06A.1.

First establish the resource baseline and confirm the images. This recipe targets the observed Windows AMD64 host with Linux containers.

```powershell
$os = Get-CimInstance Win32_OperatingSystem
$freeMiB = [math]::Round($os.FreePhysicalMemory / 1024)
"Host available memory: $freeMiB MiB"
docker version
if ($LASTEXITCODE -ne 0) { throw 'Docker engine is unavailable to this session.' }
docker compose version
if ($LASTEXITCODE -ne 0) { throw 'Docker Compose is unavailable.' }
if ((docker info --format '{{.OSType}}') -ne 'linux') { throw 'Select Linux containers.' }

docker ps -a --format '{{.Names}} {{.Status}} {{.Ports}}'
$existingContainers = @(docker ps -aq --no-trunc | Sort-Object)
$existingNetworks = @(docker network ls -q --no-trunc | Sort-Object)
$existingVolumes = @(docker volume ls -q | Sort-Object)
if (Get-NetTCPConnection -LocalPort 8091,8092 -State Listen -ErrorAction SilentlyContinue) {
  throw 'An experiment port is occupied.'
}
if ($freeMiB -lt 2560) { throw 'Allow about 2.5 GiB of free host memory before retrying.' }

$kcImage = 'docker.io/keycloak/keycloak@sha256:75b5c435a83b530caba5923922f93d47b2e3f8b4ad9e79200581122996653e55'
$pgImage = 'docker.io/library/postgres:17.12-bookworm'
docker pull --platform linux/amd64 $kcImage
if ($LASTEXITCODE -ne 0) { throw 'Keycloak digest pull failed.' }
docker pull --platform linux/amd64 $pgImage
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL pull failed.' }
docker image inspect --format '{{json .RepoDigests}} {{.Os}}/{{.Architecture}}' $kcImage $pgImage
```

The following checks Java before serving traffic. It uses a single Keycloak node with a 1,536 MiB limit and a 384 MiB PostgreSQL limit. The explicit JVM heap ceiling leaves room for native JVM memory. PostgreSQL joins only the internal DB bridge. Keycloak also joins a project-specific frontend bridge for the loopback listener. These are conservative experiment settings for a few synthetic accounts. Keycloak's production sizing figure includes 10,000 cached sessions and is a separate measurement. [Keycloak sizing](https://www.keycloak.org/high-availability/single-cluster/concepts-memory-and-cpu-sizing).

```powershell
$pocProject = 'oicunt-06a1-' + [guid]::NewGuid().ToString('N').Substring(0,12)
$pocDir = Join-Path ([System.IO.Path]::GetTempPath()) $pocProject
New-Item -ItemType Directory -Path $pocDir -ErrorAction Stop | Out-Null
$pocCompose = Join-Path $pocDir 'compose.yaml'
$env:OICUNT_06A1_DB_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$pocPassword = Read-Host 'Enter a throwaway bootstrap admin password' -AsSecureString
$env:OICUNT_06A1_ADMIN_SECRET = [pscredential]::new('poc-operator', $pocPassword).GetNetworkCredential().Password
$pocPassword.Dispose()
@'
services:
  db:
    image: docker.io/library/postgres:17.12-bookworm
    platform: linux/amd64
    mem_limit: 384m
    cpus: 0.75
    environment:
      POSTGRES_DB: oicunt_06a1
      POSTGRES_USER: oicunt_06a1
      POSTGRES_PASSWORD: ${OICUNT_06A1_DB_SECRET:?set experiment password}
    volumes:
      - pgdata:/var/lib/postgresql/data
    networks: [database]
    healthcheck:
      test: [CMD, pg_isready, -U, oicunt_06a1, -d, oicunt_06a1]
      interval: 2s
      timeout: 2s
      retries: 25
  keycloak:
    image: docker.io/keycloak/keycloak@sha256:75b5c435a83b530caba5923922f93d47b2e3f8b4ad9e79200581122996653e55
    platform: linux/amd64
    mem_limit: 1536m
    cpus: 1.5
    command: [start-dev]
    ports:
      - '127.0.0.1:8091:8080'
    networks: [frontend, database]
    environment:
      KC_DB: postgres
      KC_DB_URL: jdbc:postgresql://db:5432/oicunt_06a1
      KC_DB_USERNAME: oicunt_06a1
      KC_DB_PASSWORD: ${OICUNT_06A1_DB_SECRET:?set experiment password}
      KC_HOSTNAME: http://127.0.0.1:8091
      KC_HEALTH_ENABLED: 'true'
      KC_METRICS_ENABLED: 'true'
      KC_HTTP_MANAGEMENT_HEALTH_ENABLED: 'false'
      KC_BOOTSTRAP_ADMIN_USERNAME: poc-operator
      KC_BOOTSTRAP_ADMIN_PASSWORD: ${OICUNT_06A1_ADMIN_SECRET:?set experiment password}
      JAVA_OPTS_KC_HEAP: '-Xms256m -Xmx768m'
    depends_on:
      db:
        condition: service_healthy
volumes:
  pgdata:
networks:
  frontend:
  database:
    internal: true
'@ | Set-Content -LiteralPath $pocCompose -Encoding UTF8

function Invoke-Oicunt06a1Compose {
  docker compose -p $pocProject -f $pocCompose @args
  if ($LASTEXITCODE -ne 0) { throw 'Phase 06A.1 Compose command failed.' }
}
Invoke-Oicunt06a1Compose config --quiet
$pocJava = Invoke-Oicunt06a1Compose run --rm --no-deps --entrypoint java keycloak -version 2>&1
$pocJava
if (($pocJava -join ' ') -notmatch '(?<!\d)21\.0\.13\.1(?!\d)') {
  throw 'Patched Java version was not confirmed. Use the teardown block below.'
}
Invoke-Oicunt06a1Compose up -d --wait --wait-timeout 60 db
$pocTimer = [Diagnostics.Stopwatch]::StartNew()
Invoke-Oicunt06a1Compose up -d --no-deps keycloak
$pocStartup = $null
$pocReady = $null
while ($pocTimer.Elapsed.TotalSeconds -lt 150) {
  $availableMiB = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024
  if ($availableMiB -lt 768) {
    Invoke-Oicunt06a1Compose stop
    throw 'Host memory pressure. Use the teardown block below.'
  }
  if ($null -eq $pocStartup) {
    curl.exe -fs --max-time 2 -o NUL http://127.0.0.1:8091/health/started
    if ($LASTEXITCODE -eq 0) { $pocStartup = $pocTimer.Elapsed.TotalSeconds }
  }
  curl.exe -fs --max-time 2 -o NUL http://127.0.0.1:8091/health/ready
  if ($LASTEXITCODE -eq 0) {
    $pocReady = $pocTimer.Elapsed.TotalSeconds
    break
  }
  Start-Sleep -Seconds 1
}
if ($null -eq $pocReady) {
  Invoke-Oicunt06a1Compose ps -a
  Invoke-Oicunt06a1Compose stop
  throw 'Keycloak readiness timeout. Use the teardown block below.'
}
[pscustomobject]@{ StartedSeconds = $pocStartup; ReadySeconds = $pocReady }
Invoke-Oicunt06a1Compose exec -T keycloak java -version
Invoke-Oicunt06a1Compose exec -T db psql -U oicunt_06a1 -d oicunt_06a1 -Atc 'show server_version'
$pocIds = @(Invoke-Oicunt06a1Compose ps -q)
for ($i = 0; $i -lt 5; $i++) {
  [DateTime]::UtcNow.ToString('o')
  docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' $pocIds
  Start-Sleep -Seconds 2
}
```

Timing includes Compose launch overhead and polling. Repeat the timestamped stats loop during first login, subsequent auth and refresh. For each sample, convert the two memory readings to MiB before summing them, then report each container's range, sampled maxima and maximum combined usage at a shared timestamp. Report CPU percentage on the same samples. Docker stats are container measurements, separate from Windows memory and Docker Desktop overhead. This is a small local experiment.

## Realm and test run

In the [local Admin Console](http://127.0.0.1:8091/admin/), create realm `oicunt-06a1` and user attribute `tenant_id` with both view and edit restricted to administrators. Disable public sign-up. Use RS256, a five-minute access token, Revoke Refresh Token enabled, Refresh Token Max Reuse zero, and short online sessions. Create an `oicunt-gateway` client role `ai:use`. Create `billy-web` as a confidential client with Standard Flow, S256 required, Full Scope Allowed off, and exact callback `http://127.0.0.1:8092/callback`. Enable the access-token `at+jwt` header option, scope-map only the Gateway role, and disable implicit, direct access, device, service accounts, offline and exchange grants. Keep anonymous registration closed. Add access-token-only mappers for audience `https://api.oicunt.ai`, the managed tenant attribute and the Gateway client role at `resource_access.oicunt-gateway.roles`. Disable broader audience and role mappers for this client. Create three synthetic users with distinct tenant UUIDs, and grant two the Gateway role. Use a fourth without a tenant if needed. [Keycloak administration](https://www.keycloak.org/docs/26.8.2/server_admin/) · [Header option](https://www.keycloak.org/docs/26.2.5/release_notes/).

```powershell
$issuer = 'http://127.0.0.1:8091/realms/oicunt-06a1'
$metadata = Invoke-RestMethod "$issuer/.well-known/openid-configuration"
if ($metadata.issuer -cne $issuer) { throw 'Issuer mismatch.' }
$metadata | Select-Object issuer,authorization_endpoint,token_endpoint,jwks_uri,revocation_endpoint,end_session_endpoint,code_challenge_methods_supported
(Invoke-RestMethod $metadata.jwks_uri).keys | Select-Object kid,kty,alg,use
```

Use an isolated relying party on loopback 8092 with a maintained OIDC client and a back-channel receiver reachable from Keycloak on the project frontend bridge. It must track one-time state and nonce, perform S256 and confidential exchange, independently verify the access token with the discovered keys, and record only sanitized results. The bootstrap covers infrastructure and discovery. The relying-party harness remains to be run. Use the evidence matrix above for acceptance and record observed outcomes individually. For persistence, capture the IDs, client configuration and public key IDs, restart only the experiment container using `Invoke-Oicunt06a1Compose restart keycloak`, poll readiness again, then repeat discovery, login and checks of active sessions. [Endpoints](https://www.keycloak.org/securing-apps/oidc-layers) · [Health probes](https://www.keycloak.org/observability/health).

## Teardown and disposition

Stop the isolated relying party separately if it was started on the host. In the same PowerShell session, remove only the uniquely named project resources and its generated Compose file.

```powershell
Invoke-Oicunt06a1Compose down --volumes
docker ps -a --filter "label=com.docker.compose.project=$pocProject" --format '{{.Names}}'
docker network ls --filter "label=com.docker.compose.project=$pocProject" --format '{{.Name}}'
docker volume ls --filter "label=com.docker.compose.project=$pocProject" --format '{{.Name}}'
$currentContainers = @(docker ps -aq --no-trunc | Sort-Object)
$currentNetworks = @(docker network ls -q --no-trunc | Sort-Object)
$currentVolumes = @(docker volume ls -q | Sort-Object)
if (($existingContainers -join ',') -cne ($currentContainers -join ',')) { 'Container inventory differs' }
if (($existingNetworks -join ',') -cne ($currentNetworks -join ',')) { 'Network inventory differs' }
if (($existingVolumes -join ',') -cne ($currentVolumes -join ',')) { 'Volume inventory differs' }
Get-NetTCPConnection -LocalPort 8091,8092 -State Listen -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $pocCompose -ErrorAction Stop
Remove-Item -LiteralPath $pocDir -ErrorAction Stop
Remove-Item Env:OICUNT_06A1_DB_SECRET,Env:OICUNT_06A1_ADMIN_SECRET -ErrorAction SilentlyContinue
```

**Recommendation.** Keep Keycloak provisionally preferred. The advisory and offline Gateway baseline support proceeding with the disposable experiment once the host constraints are resolved. The Phase 06A planning figure of about $24/month for a small app VM with existing PostgreSQL, or $39/month with a new entry-level PostgreSQL instance, remains an estimate. This preflight yields no new capacity or operating-cost evidence. Keep the approved token validation requirements and the Phase 06C and 06D gates. Reassess after capturing the missing runtime evidence before approving permanent implementation. [Architecture estimates](../identity-service.md#6-persistence-and-operating-requirements).
