// The push services browsers use. A browser on any other service can't be reached.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome and most Chromium browsers
  /^jmt17\.google\.com$/, // Chrome beta, dev and canary
  /^([a-z0-9-]+\.)+push\.services\.mozilla\.com$/, // Firefox
  /^([a-z0-9-]+\.)+push\.apple\.com$/, // Safari
  /^([a-z0-9-]+\.)+notify\.windows\.com$/, // Edge
];

/**
 * Whether a subscription's endpoint is on a known push service, so a user
 * can't make the server call an address of their choosing.
 */
export const isKnownPushEndpoint = (endpoint: string): boolean => {
  if (!URL.canParse(endpoint)) return false;
  const { hostname } = new URL(endpoint);
  return (
    // web-push parses the URL with a different parser. An address that spells out its plain host leaves no room to disagree.
    endpoint.startsWith(`https://${hostname}/`) &&
    // Past 255 characters that parser drops the host and the request goes to localhost.
    hostname.length <= 253 &&
    PUSH_HOSTS.some((host) => host.test(hostname))
  );
};
