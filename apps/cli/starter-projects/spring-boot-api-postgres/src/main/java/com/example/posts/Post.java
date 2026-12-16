package com.example.posts;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "posts")
public class Post {

	@Id
	private UUID id;

	private String title;

	private String content;

	private String authorEmail;

	private Instant createdAt;

	protected Post() {
	}

	public Post(String title, String content, String authorEmail) {
		this.id = UUID.randomUUID();
		this.title = title;
		this.content = content;
		this.authorEmail = authorEmail;
		this.createdAt = Instant.now();
	}

	public UUID getId() {
		return id;
	}

	public String getTitle() {
		return title;
	}

	public String getContent() {
		return content;
	}

	public String getAuthorEmail() {
		return authorEmail;
	}

	public Instant getCreatedAt() {
		return createdAt;
	}

}
