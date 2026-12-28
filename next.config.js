// next.config.js
const { assertStagingEnvironment } = require("./lib/stagingEnvironment.cjs");
assertStagingEnvironment();
/** @type {import('next').NextConfig} */
const nextConfig = {};
module.exports = nextConfig;
