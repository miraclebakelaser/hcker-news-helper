export type SenderRule = {
  hostname: string;
  protocol: "http:" | "https:";
};

const localSenderRules: SenderRule[] = [
  {
    protocol: "http:",
    hostname: "localhost",
  },
  {
    protocol: "http:",
    hostname: "127.0.0.1",
  },
];

export const productionSenderRules: SenderRule[] = [
  {
    protocol: "https:",
    hostname: "hcker.news",
  },
];

export const developmentSenderRules: SenderRule[] = [
  ...productionSenderRules,
  ...localSenderRules,
];

export const localMatches = localSenderRules.map(
  (rule) => `${rule.protocol.slice(0, -1)}://${rule.hostname}/*`
);

export function getSenderRules(mode = import.meta.env.MODE) {
  return mode === "development"
    ? developmentSenderRules
    : productionSenderRules;
}

export function isAllowedSenderUrl(url: URL, rules: SenderRule[]) {
  return rules.some(
    (rule) => url.protocol === rule.protocol && url.hostname === rule.hostname
  );
}
