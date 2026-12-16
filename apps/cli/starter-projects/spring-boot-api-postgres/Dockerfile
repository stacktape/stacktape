FROM public.ecr.aws/docker/library/maven:3-eclipse-temurin-25 AS build
WORKDIR /app
COPY pom.xml ./
RUN mvn --batch-mode --quiet dependency:go-offline
COPY src ./src
RUN mvn --batch-mode --quiet package

FROM public.ecr.aws/docker/library/eclipse-temurin:25-jre
WORKDIR /app
COPY --from=build /app/target/*.jar app.jar
USER 1000
CMD ["java", "-XX:MaxRAMPercentage=75", "-jar", "app.jar"]
