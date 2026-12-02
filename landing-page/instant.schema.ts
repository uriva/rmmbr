import { i } from "@instantdb/react";

const schema = i.schema({
  entities: {
    $users: i.entity({
      email: i.string().unique().indexed().optional(),
    }),
    serviceTokens: i.entity({
      tokenHash: i.string().unique().indexed(),
      tokenPrefix: i.string().indexed(),
      label: i.string().optional(),
      status: i.string().indexed(),
      createdAt: i.date().indexed(),
      lastUsedAt: i.date().optional().indexed(),
      revokedAt: i.date().optional().indexed(),
      expiresAt: i.date().optional().indexed(),
    }),
    billingAccounts: i.entity({
      plan: i.string().indexed(),
      stripeCustomerId: i.string().optional().indexed(),
      stripeSubscriptionId: i.string().optional().indexed(),
      subscriptionStatus: i.string().optional(),
      currentPeriodEnd: i.date().optional(),
      updatedAt: i.date(),
    }),
  },
  links: {
    serviceTokenOwner: {
      forward: {
        on: "serviceTokens",
        has: "one",
        label: "$user",
        required: true,
      },
      reverse: {
        on: "$users",
        has: "many",
        label: "serviceTokens",
      },
    },
    billingAccountOwner: {
      forward: {
        on: "billingAccounts",
        has: "one",
        label: "$user",
        required: true,
      },
      reverse: {
        on: "$users",
        has: "one",
        label: "billingAccount",
      },
    },
  },
});

export default schema;
