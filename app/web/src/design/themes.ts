import { forestTheme as standard, type VisualTheme } from "@mothership/ui/theme";
import { standard as example } from "../../../../examples/console-extensions/minimal-theme/theme";

export { standard };

// Small geometric samples keep the handbook independent of installed packages and artwork.
export const illustrated = {
  ...example,
  light: { ...example.light, brand: example.light.link },
  dark: { ...example.dark, brand: example.dark.link },
  assets: {
    scene: "data:image/webp;base64,UklGRkoDAABXRUJQVlA4TD0DAAAvNwRHAB8gJCBTHyRmUtA2ChwzcC9gDiEBsUPTrPV5/sO2E8A/UI4kR5IkNUYEJICeAQl4wJkcJq/drKpMQTj81xH9n4Cvb/9/+//b/481LaRroUILDS0ApoQEXAkFhBIagBIAwHSQ/3Ed1H9CB/0f6AD/ayrI/3MV1P+FCvr/8N6vu39sBZemgbxyDdRVaKCvoAG8aArIV1wB9UoooF+BAvCy7S9f8/3Va7G/fg37w5u2vXzHt1fvxPb6HWwPb9vu8j3fXb0Xu+s3fs/5kzVoIcVQYmgx4KP2df3r7h9f28zP+N7qM7G3/gz2hg/b1vJTvrX6VGytP4Wt4eO2s/yc76w+Fzvrz2FnuNE2lnf4xuqO2FjfgY3hVttX3uP7qntiX30P9oWbbVt5l2+r7opt9V3YFm63XeV9vqu6L3bV92FXeKBtKp/gm6onxKb6CdgUHml7ymf4nuoZsad+BvaEh9qW8im+pXpKbKmfgi1BCymGEkOLAVpIMZQYWgzQQoqhxNBigBZSDCWGFgO0kGIoMbQYoIUUQ4mhxQAtpBhKDC0GaCHFUGJoMUALKYYSQ4sBWkgxlBhaDNBCiqHE0GKAFlIMJYYWA7SQYigxtBighRRDiaHFAC2kGEoMLQYMaV9LzCl8CzVFbKGnwBYwpu0g5/Ad1Byxg54DO8CgtoGcxDdQk8QGehJsAKMafzmL81ezBH89C/jDsMZeTuPs1TTBXk8D9jCucZfzOHc1T3DX84A7DGzM5UTOXE0UzPVEYA4jG285k/NWMwVvPRN4w9DGWk7lrNVUwVpPBdYwtnGWczlnNVdw1nOBMwxujOVkzlhNFoz1ZGAMoxtfOZvzVbMFXz0b+MLwxlZO52zVdMFWTwe2ML5xlfM5VzVfcNXzgSsc0JjKEzhTdYJgqk8ApnBE4ynP4DzVGYKnPgN4wiGNpTyFs1SnCJb6FGAJxzSO8hzOUZ0jOOpzgCMc1BjKkzhDdZJgqE8ChnBU4yfP4vzUWYKfPgv4wWGNnTyNs1OnCXb6NGAHxzVu8jzOTZ0nuOnzgBsc2JjJEzkzdaJgpk8EZnBk4yXP5LzUmYKXPhN4waGNlTyVs1KnClb6VHgEAA==",
    model: "data:image/webp;base64,UklGRjYAAABXRUJQVlA4TCkAAAAvH8AHEA8wtKM47fMf8FDTSAp0DpCAf3eUdFfxIyCi/xOA2KTJSf0FZQA=",
    agent: "data:image/webp;base64,UklGRjQAAABXRUJQVlA4TCgAAAAvH8AHEA8wtKM47fMf8FATAAlDAyLQv52nH5+zQET/JwD14IG09Qtt",
    skill: "data:image/webp;base64,UklGRjQAAABXRUJQVlA4TCgAAAAvH8AHEA8wtKM47fMf8FATgBCkgQj6tzPajPckiOj/BGBuPkurXxgD",
    mcp: "data:image/webp;base64,UklGRjQAAABXRUJQVlA4TCgAAAAvH8AHEA8wtKM47fMf8FASAA1DAyLQvx1yDrlXIKL/E4BZ81El2kEb",
    modelEmblem: "data:image/webp;base64,UklGRjQAAABXRUJQVlA4TCcAAAAvH8AHEA8wtKM47fMf8DASSco2IAL92yFx71AEiOh/gKljk/4NAAAA",
    organizationEmblem: "data:image/webp;base64,UklGRjYAAABXRUJQVlA4TCoAAAAvH8AHEA8wtKM47fMf8FDSRhK0DlbC+Xd38Niy+wVE9H8C0O98IiTLoQw=",
  },
} as const satisfies VisualTheme;
