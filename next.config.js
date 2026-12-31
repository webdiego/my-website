/** @type {import('next').NextConfig} */
const nextConfig = {
  // next dev would otherwise write an AGENTS.md into the repo
  agentRules: false,
  // public files are otherwise checked again on every visit; a week, as a track may be replaced under its name
  headers: async () => [{ source: "/music/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=604800" }] }],
};

module.exports = nextConfig;
