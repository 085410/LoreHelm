# Deploy the LoreHelm Skill executor

The executor uses a separate Docker daemon and gVisor for document and data Skills. LoreHelm connects to a controller over an authenticated HTTP endpoint. Keep the daemon socket accessible to the controller account and reserve its image store for Skill execution.

## Prepare the executor

1. Review the isolation boundary and controller requirements in [Skill executor setup](README.md).
2. Configure a dedicated daemon with the gVisor runtime. Use the [daemon template](daemon.example.json) and the [dedicated daemon service template](lorehelm-skill-docker.service.example) as references for a user namespace remapping deployment. Keep its state and socket paths separate from any other daemon.
3. Create the operator-owned environment file from [the example](config.example.env). Use the values appropriate for the selected runtime boundary. For user namespace remapping, also review [the example settings](userns.example.env).
4. Build the execution profile on the dedicated daemon. Record the resulting image ID as the controller image pin. Restrict the environment file to the controller account. Use a distinct token for each deployment.
5. Build and start the controller following the README. Run its `--check` command with the selected environment before connecting LoreHelm.

## Connect LoreHelm

Enable the executor through the LoreHelm API configuration. Set `SKILL_EXECUTOR_ENABLED=true`, `SKILL_EXECUTOR_URL`, and `SKILL_EXECUTOR_TOKEN`. For containerized deployments, resolve the controller from the LoreHelm API container and keep the endpoint on a private network. The account still needs the application's run-code permission and access to the Skill.

After configuring the controller, verify the pinned executor profile and run a Skill with a synthetic document. Inspect the result, artifact delivery, and account access before enabling use in a workspace.

## Update or roll back

Keep the old image ID and the current controller configuration during an update. Verify that jobs have finished, build the replacement image on the dedicated daemon, and run the trusted readiness probe before reopening access. If verification fails, restore the old image pin and re-run the probe. Service templates and execution profiles are part of the source tree.
