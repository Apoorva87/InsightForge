# InsightForge hosted lesson viewer

Copied from `insightforge/viewer/` on the InsightForge `youtube-stream` branch at commit `4e4d24f`.
The upstream generator is `build_hosted_shell()`. The shell SHA-256 is
`3d09184bfdd342b14c77eeb8a9e2769fe26b5f7299bdbbcc48ef87ccdf1447fd`.

The server substitutes the trusted shell's nonce, static URL prefix and script-context-escaped lesson JSON
after authorizing the request. Dependency versions and licenses are under `static/`.
