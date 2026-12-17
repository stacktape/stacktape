package com.example.posts;

import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface PostRepository extends JpaRepository<Post, UUID> {

	List<Post> findTop50ByOrderByCreatedAtDesc();

}
