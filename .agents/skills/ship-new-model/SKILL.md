---
name: ship-new-model
description: Use when asked to get a new detection model to production from start to finish - "train and ship a new model", "new data is in, get it into the app", "full model release", "do the whole model update". Points at the runbook in the model repo that trains on Roboflow, cuts and publishes a release, bumps this app to it, and pushes main. Asking for it authorizes one training run and both pushes. Never run it unprompted. For only the app-side bump, use shipping-a-model.
---

# Shipping a new model end to end

The whole lifecycle, from new images in Roboflow to this app running the new model, is one procedure and it lives in the model repo:

```
~/Development/las-vegas-metro-rfdetr-small/.agents/skills/ship-model/SKILL.md
```

Read that file and follow it. It is the source of truth for the order, the stops, and what the request authorizes. Nothing from it is copied here, because a second copy would drift and nothing would mark which one is current.

It runs five stages. The first three happen in the model repo and the last two happen here:

| Stage                              | Repo  | Written down in                 |
| ---------------------------------- | ----- | ------------------------------- |
| 1. Train and download the weights  | model | `train-model` there             |
| 2. Export, verify, changelog, tag  | model | `cut-release` there             |
| 3. Publish the tag to Hugging Face | model | `push-release` there            |
| 4. Bump the revision and threshold | app   | `shipping-a-model` in this repo |
| 5. Push `main`                     | app   | `ship-model` there              |

## Before starting from this repo

Starting here rather than in the model repo changes nothing about the procedure, but three things that are automatic over there have to be checked first. Check them before any training starts, since a failure found later has already cost credits.

- **The model repo is reachable.** Most of the work happens in `~/Development/las-vegas-metro-rfdetr-small`. If this session cannot read and write there, stop and ask for it to be added as a working directory.
- **The Roboflow and Hugging Face tools are available.** Training and the weights download go through the Roboflow MCP tools. That server is configured in the model repo, so a session that started here may not have it. If `projects_get` or `trainings_create` is missing, stop and say so. Do not fall back to raw API calls with a key from the environment.
- **The model repo's instructions apply while working in it.** Its `AGENTS.md` holds rules this repo does not have, among them how to read a release's metrics and the style for its changelog and commits. Read it before stage 1. Its skills are read by path, the same way as the runbook above.

Use `git -C <repo>` or absolute paths throughout. The run moves between two repos and a stray `cd` puts a commit in the wrong one.

## What this repo's skills still own

Stage 4 is `shipping-a-model`'s release runbook, unchanged. Its browser check is `verifying-in-browser`. `pnpm check` and `pnpm test` have to be green before the commit, as for any change here.

The device check at the end of `shipping-a-model` cannot be run by an agent. The app is pushed without it, and the report says so as its first open item.

## Other models

This covers the default model only, the RF-DETR Small checkpoint. The nano variant and the COCO detector come from their own repos and have no end-to-end runbook.
