// Signs the phone update app-update.mjs made, with the private key in PHONE_UPDATE_KEY (PEM):
//   node mobile/scripts/sign-app-update.mjs <folder> <certificate> [commit]
// Nothing but Node, and nothing installed, so no package is ever near the key. It refuses what a phone would refuse, where
// someone sees it: a key that isn't the certificate's, a certificate that can't sign code, a file missing or changed.
import { createHash, createPrivateKey, sign, verify, X509Certificate } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fail = (why) => { console.error(`${process.env.GITHUB_ACTIONS ? "::error::" : ""}${why}`); process.exit(1); };
const [folder, certificatePath, commit] = process.argv.slice(2);
if (!folder || !certificatePath) fail("Usage: node sign-app-update.mjs <folder> <certificate> [commit]");

const pem = process.env.PHONE_UPDATE_KEY?.trim();
if (!pem) fail("No key to sign the phone update with: PHONE_UPDATE_KEY is empty (mobile/README.md, Updates)");
if (!existsSync(certificatePath)) fail(`The app has no certificate to check updates with: ${certificatePath} is missing (mobile/README.md, Updates)`);
let key;
// The error could quote the key.
try { key = createPrivateKey(pem); } catch { fail("PHONE_UPDATE_KEY is not a private key in PEM form"); }
const certificate = new X509Certificate(readFileSync(certificatePath));
if (key.asymmetricKeyType !== "rsa") fail("PHONE_UPDATE_KEY is not an RSA key, the only kind the phone checks");
if (!certificate.checkPrivateKey(key)) fail("PHONE_UPDATE_KEY is not the key of the certificate in the app: every phone would refuse this update");
// What expo-updates asks of it (CertificateChain.swift): valid today, and for signing code.
const now = new Date();
if (now < new Date(certificate.validFrom) || now > new Date(certificate.validTo)) fail(`The app's certificate is valid from ${certificate.validFrom} to ${certificate.validTo}`);
if (!certificate.keyUsage?.includes("1.3.6.1.5.5.7.3.3")) fail("The app's certificate is not one for signing code");

const builds = readdirSync(join(folder, "ios"));
if (!builds.length) fail(`No phone update in ${folder}`);
for (const build of builds) {
  const body = readFileSync(join(folder, "ios", build, "manifest.json"));
  const manifest = JSON.parse(body.toString("utf8"));
  if (manifest.runtimeVersion !== build) fail(`The phone update for ${build} says it is for ${manifest.runtimeVersion}`);
  if (commit && manifest.extra.perry.commit !== commit) fail(`The phone update is of commit ${manifest.extra.perry.commit}, not ${commit}`);
  for (const { hash, url } of [manifest.launchAsset, ...manifest.assets]) {
    const name = Buffer.from(hash, "base64url").toString("hex");
    const file = join(folder, "files", name);
    if (url !== `files/${name}` || !existsSync(file) || createHash("sha256").update(readFileSync(file)).digest("hex") !== name) fail(`A file of the phone update is missing or was changed: ${name}`);
  }
  const signature = sign("RSA-SHA256", body, key);
  if (!verify("RSA-SHA256", body, certificate.publicKey, signature)) fail("The signature doesn't match the app's certificate");
  // The expo-signature header, as Perry sends it.
  writeFileSync(join(folder, "ios", build, "signature"), `sig="${signature.toString("base64")}", keyid="perry", alg="rsa-v1_5-sha256"`);
  console.log(`Signed phone update ${manifest.id} for native build ${build}`);
}
