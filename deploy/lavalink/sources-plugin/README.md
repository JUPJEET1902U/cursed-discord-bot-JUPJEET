# DizzyBot SoundCloud source component

Origin: john9474/dizzybot, `cf4fd528a51fa87910e2bfef88537e179216e5cc` (archive supplied by the CURSED owner). Upstream repository: https://github.com/john9474/dizzybot. GNU GPL-3.0, see LICENSE. This component is separate from the ISC JavaScript application.

The six SoundCloud Java classes, registration resource and four upstream test classes are imported from the archive's sources-plugin. Only SoundCloud is packaged; Spotify and other providers are not included. The POM restricts LavaSrc to test scope for the upstream mock classes; SoundCloudSource defaults cross-provider substitution off to preserve explicit links. The decoder and playlist implementation are retained.

Build with Java 17 and `mvn -B -ntp verify`, using the pinned Lavalink API and LavaPlayer versions in pom.xml. The deployment Dockerfile builds the artifact without installing server software on the operator's computer. The source, license and build instructions ship with the runtime image and CI artifact. Upstream copyright and license notices remain applicable. This component does not grant rights to access restricted audio.
