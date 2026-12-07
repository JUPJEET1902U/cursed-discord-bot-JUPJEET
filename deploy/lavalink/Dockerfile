FROM maven:3.9.11-eclipse-temurin-17 AS plugin
WORKDIR /build
COPY sources-plugin/ .
RUN mvn -B -ntp verify

FROM ghcr.io/lavalink-devs/lavalink:4.2.2
USER root
COPY --from=plugin --chown=lavalink:lavalink /build/target/dizzybot-sources.jar /opt/Lavalink/plugins/dizzybot-sources.jar
COPY --chown=lavalink:lavalink application.yml /opt/Lavalink/application.yml
COPY --chown=lavalink:lavalink sources-plugin/ /opt/Lavalink/corresponding-source/dizzybot-sources/
USER lavalink
