package com.example.posts;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/posts")
public class PostController {

	public record NewPost(@NotBlank @Size(max = 255) String title, String content, @Size(max = 255) String authorEmail) {
	}

	private final PostRepository posts;

	public PostController(PostRepository posts) {
		this.posts = posts;
	}

	@GetMapping
	public List<Post> list() {
		return posts.findTop50ByOrderByCreatedAtDesc();
	}

	@GetMapping("/{id}")
	public Post get(@PathVariable UUID id) {
		return posts.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
	}

	@PostMapping
	@ResponseStatus(HttpStatus.CREATED)
	public Post create(@Valid @RequestBody NewPost post) {
		return posts.save(new Post(post.title(), post.content(), post.authorEmail()));
	}

	@DeleteMapping("/{id}")
	@ResponseStatus(HttpStatus.NO_CONTENT)
	public void delete(@PathVariable UUID id) {
		posts.deleteById(id);
	}

}
